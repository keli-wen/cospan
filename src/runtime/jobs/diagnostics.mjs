import fs from 'node:fs';
import { boundSnapshot } from '../observation.mjs';
import { getHarness } from '../harnesses/index.mjs';
import {
  DEFAULT_SEND_TIMEOUT,
  durationToMs,
  JOB_EXIT_CODES,
  MAX_BACKGROUND_MS,
  MAX_BACKGROUND_TIMEOUT,
} from './contract.mjs';
import {
  findJob,
  liveJobOutcome,
  liveJobStatus,
  PID_REUSED_ERROR,
  readFinalStatusMeta,
  repoRoot,
  resolveJob,
} from './store.mjs';
import { fileExistsRetry, readTextRetry } from './state-lock.mjs';
import { writeOutputFile } from '../file-io.mjs';

export const CRASH_SANDBOX_HINT =
  'The worker pid is not visible from this process. If the job was started from an ' +
  'unsandboxed/MCP context, rerun wait/status/result from the same context before ' +
  'treating it as crashed.';

const ACTIVE_TIMEOUT_WINDOW_S = 180;
const SINGLE_TOOL_STALL_WINDOW_S = 600;

const CLI_ACCESS_ERRORS = [
  /\b(unsupported|unknown|invalid) model\b|model_not_found/i,
  /\bmodel\b.{0,120}\b(not supported|unsupported|not available|unavailable|not found|does not exist)/i,
  /\b(unauthorized|unauthenticated|authentication[ _](failed|required|error)|invalid[ _]api[ _]key)\b/i,
  /\b(not logged in|please (log|sign) in|login required|subscription (required|expired))\b/i,
  /\b(requires? .{0,32}subscription|do not have access to (the |this )?model)\b/i,
];

export function formatCliFailure(message, binary, ctx) {
  const adapterHint = ctx?.adapter?.formatFailureHint?.({ ...ctx, message });
  if (adapterHint) return `${message}\n${adapterHint}`;

  const badFlag =
    /\b(unknown|unexpected|unsupported|unrecognized) (cli )?(argument|option|flag)s?\b|no such option/i;
  let hint;
  if (badFlag.test(message)) {
    hint = 'Update this CLI to the latest version.';
  } else if (CLI_ACCESS_ERRORS.some((pattern) => pattern.test(message))) {
    hint = 'Check your CLI login and subscription, or update this CLI to the latest version.';
  } else {
    return message;
  }
  return `${message}\n[cospan] CLI: ${binary}\n${hint} Run cospan doctor --check.`;
}

export function isTimeoutReason(reason) {
  return reason === 'response_timeout' || reason === 'hard_timeout';
}

export function readTail(file, limit = 8192) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, limit));
    fs.readSync(fd, buffer, 0, buffer.length, Math.max(0, size - buffer.length));
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function computeSuggestedTimeout(job) {
  const previous = durationToMs(job.timeout) || durationToMs(DEFAULT_SEND_TIMEOUT);
  const next = Math.min(previous * 2, MAX_BACKGROUND_MS);
  const suggested = next % 60000 === 0 ? `${next / 60000}m` : `${Math.round(next / 1000)}s`;
  return { suggested, atCeiling: next <= previous };
}

function readProgressSnapshot(file) {
  if (!file) return null;
  try {
    const parsed = JSON.parse(readTextRetry(file));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseTimestamp(value) {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

function secondsSince(endMs, startMs) {
  if (!Number.isFinite(endMs) || !Number.isFinite(startMs)) return null;
  return Math.max(0, Math.floor((endMs - startMs) / 1000));
}

// Estimate stalls from observation.mjs's five-entry activity window without replaying events.
function singleToolRunningSeconds(activities, endMs) {
  if (!Array.isArray(activities)) return null;
  let runningStartedAt = Infinity;
  let completedAt = -Infinity;
  // The tracker updates entries in place, so a completion can precede a running item in the array.
  for (const item of activities) {
    if (item?.status === 'running') {
      const startedAt = parseTimestamp(item.started_at);
      if (startedAt < runningStartedAt) runningStartedAt = startedAt;
    } else if (item?.status === 'done' || item?.status === 'error') {
      const updatedAt = parseTimestamp(item.updated_at);
      if (updatedAt > completedAt) completedAt = updatedAt;
    }
  }
  const recentCompletion = completedAt > endMs - SINGLE_TOOL_STALL_WINDOW_S * 1000;
  return recentCompletion && completedAt > runningStartedAt
    ? null
    : secondsSince(endMs, runningStartedAt);
}

function readTimeoutActivity(job, snapshot) {
  let endMs = parseTimestamp(job.finished_at);
  if (!Number.isFinite(endMs)) endMs = parseTimestamp(readFinalStatusMeta(job)?.finished_at);
  if (job.reason === 'hard_timeout') {
    // Process cleanup can finish after the hard deadline.
    const deadlineMs = parseTimestamp(job.hard_deadline_at);
    if (Number.isFinite(deadlineMs)) {
      endMs = Number.isFinite(endMs) ? Math.min(endMs, deadlineMs) : deadlineMs;
    }
  }
  const idle = secondsSince(endMs, parseTimestamp(snapshot?.last_event_at));
  // Flow progress entries describe workflow stages.
  const running =
    job.target === 'flow' ? null : singleToolRunningSeconds(snapshot?.recent_activities, endMs);
  const phase = typeof snapshot?.phase === 'string' && snapshot.phase;
  return {
    idle_seconds_at_timeout: idle,
    single_tool_running_seconds: running,
    active_at_timeout:
      idle !== null && idle <= ACTIVE_TIMEOUT_WINDOW_S && !isSingleToolStalled(running),
    ...(phase ? { phase } : {}),
  };
}

function isSingleToolStalled(runningSeconds) {
  return runningSeconds !== null && runningSeconds >= SINGLE_TOOL_STALL_WINDOW_S;
}

function formatTimeoutActivity(activity, target) {
  const { active_at_timeout: active, idle_seconds_at_timeout: idle, phase } = activity;
  const phaseContext = phase ? `phase: ${phase}, ` : '';
  if (target === 'flow') {
    if (active) {
      return (
        'Timed out after recent stage activity ' +
        `(${phaseContext}last stage event ${idle}s earlier).`
      );
    }
    return idle === null
      ? 'Stage activity timing unavailable at timeout.'
      : `No stage transition for ${idle}s before timeout.`;
  }
  const running = activity.single_tool_running_seconds;
  if (active) {
    return `Timed out while active (${phaseContext}last event ${idle}s earlier).`;
  }
  if (isSingleToolStalled(running)) {
    return (
      `A single tool call was running for ${running}s without a recent tool completion. ` +
      'Check for a stall or loop.'
    );
  }
  return idle === null
    ? 'Activity timing unavailable at timeout.'
    : `No activity for ${idle}s before timeout. Check for a stall or blockage.`;
}

function formatFlowRerunTarget(job) {
  const raw = String(job.flow_specifier || job.model || '<flow-name>');
  return /\s/u.test(raw) ? JSON.stringify(raw) : raw;
}

function buildFlowRecoveryHint(job, timeout) {
  const flowTarget = formatFlowRerunTarget(job);
  if (timeout) {
    const { suggested, atCeiling } = timeout;
    return {
      inspect: `git status --short; git diff; cospan flow trace ${job.id}`,
      continue: `cospan flow continue ${job.id} --timeout ${suggested}`,
      restart: null,
      rerun: `cospan flow ${flowTarget} --timeout ${suggested} --prompt "..."`,
      note:
        (atCeiling ? `Flow reached the ${MAX_BACKGROUND_TIMEOUT} hard ceiling. ` : '') +
        'Check workspace changes, inspect child jobs, and review ' +
        `\`cospan flow trace ${job.id}\`. Then ask the user whether ` +
        (atCeiling
          ? 'to resume or rerun.'
          : `to resume or rerun with a larger timeout (suggested: ${suggested}).`),
    };
  }
  if (job.reason === 'blocked') {
    return {
      inspect: `cospan result ${job.id}; cospan flow trace ${job.id}`,
      continue: `cospan flow continue ${job.id} --prompt "..."`,
      restart: null,
      rerun: `cospan flow ${flowTarget} --prompt "..."`,
      note:
        `Inspect the blocker report, then resume with \`cospan flow continue ${job.id} ` +
        '--prompt "..."` or start a new flow.',
    };
  }
  return {
    inspect: `git status --short; git diff; cospan flow trace ${job.id}`,
    continue: `cospan flow continue ${job.id}`,
    restart: null,
    rerun: `cospan flow ${flowTarget} --prompt "..."`,
  };
}

function formatSendTimeoutNote(hasConv, { suggested, atCeiling }) {
  if (!hasConv) {
    return (
      'No conversation ID is available yet. ' +
      'Inspect workspace changes and ask the user before restarting.'
    );
  }
  if (atCeiling) {
    return (
      `Turn reached the ${MAX_BACKGROUND_TIMEOUT} hard ceiling; inspect workspace changes ` +
      `and ask the user whether to continue for another ${suggested} turn.`
    );
  }
  return (
    `Ask the user whether to continue with a larger timeout (suggested: ${suggested}) ` +
    'or inspect the workspace first.'
  );
}

export function timeoutRecovery(job, snapshot = readProgressSnapshot(job.progress_file)) {
  if (job.target === 'flow' && !isTimeoutReason(job.reason)) return buildFlowRecoveryHint(job);
  const { suggested, atCeiling } = computeSuggestedTimeout(job);
  const activity = readTimeoutActivity(job, snapshot);
  const activityNote = formatTimeoutActivity(activity, job.target);
  const recovery = {
    requires_user_confirmation: true,
    suggested_timeout: suggested,
    at_timeout_ceiling: atCeiling,
    ...activity,
  };
  if (job.target === 'flow') {
    const flow = buildFlowRecoveryHint(job, { suggested, atCeiling });
    return { ...recovery, ...flow, note: `${activityNote} ${flow.note}` };
  }
  const hasConv = Boolean(job.conversation_id);
  return {
    ...recovery,
    inspect: 'git status --short; git diff; git diff --cached',
    continue: hasConv
      ? `cospan continue --id ${job.id} --timeout ${suggested} ` +
        '--prompt "Continue after inspecting partial workspace changes"'
      : null,
    restart: `cospan restart ${job.id} --timeout ${suggested}`,
    note: `${activityNote} ${formatSendTimeoutNote(hasConv, { suggested, atCeiling })}`,
  };
}

function computeLogState(logBytes) {
  if (logBytes === null) return 'missing';
  return logBytes === 0 ? 'empty' : 'present';
}

function buildRecoveryHint(job) {
  if (isTimeoutReason(job.reason)) return timeoutRecovery(job);
  if (job.target === 'flow') return buildFlowRecoveryHint(job);
  return {
    inspect: 'git status --short; git diff',
    continue: job.conversation_id
      ? `cospan continue --id ${job.id} ` +
        '--prompt "Continue after inspecting partial workspace changes"'
      : null,
    restart: `cospan restart ${job.id}`,
  };
}

export function diagnosticPacket(job) {
  let logBytes = null;
  try {
    logBytes = fs.statSync(job.log_file).size;
  } catch {}
  return {
    job_id: job.id,
    target: job.target,
    readonly: Boolean(job.readonly),
    cwd: job.cwd || process.cwd(),
    status: liveJobStatus(job),
    ...(job.reason ? { reason: job.reason } : {}),
    started_at: job.started_at,
    worker_started_at: job.worker_started_at || null,
    finished_at: job.finished_at || null,
    pid: job.pid,
    target_pid: job.target_pid || null,
    log_bytes: logBytes,
    log_state: computeLogState(logBytes),
    result_exists: fileExistsRetry(job.result_file),
    log_file: job.log_file,
    events_file: job.events_file || null,
    conversation_id: job.conversation_id || null,
    model: job.model || null,
    effort: job.effort || null,
    ...(job.native ? { native: job.native } : {}),
    recovery: buildRecoveryHint(job),
  };
}

export function readObservation(job, status = liveJobStatus(job)) {
  const snapshot = readProgressSnapshot(job.progress_file) ?? {
    recent_activities: [],
    latest_text: null,
    last_event_at: null,
    warnings: ['No activity record is available for this job yet.'],
  };
  return boundSnapshot({
    ...snapshot,
    job_id: job.id,
    target: job.target,
    readonly: Boolean(job.readonly),
    status,
    started_at: job.started_at,
    observed_at: new Date().toISOString(),
    elapsed_seconds: Math.max(0, Math.round((Date.now() - Date.parse(job.started_at)) / 1000)),
    details: {
      raw_output: job.events_file || null,
      diagnostics: job.log_file,
      result: job.result_file,
    },
  });
}

function defaultFailureReason(status) {
  if (status === 'crashed') return 'worker_crashed';
  if (status === 'canceled') return 'canceled';
  return 'job_error';
}

function nonDoneSummary(status, reason, recovery, target) {
  if (status === 'attention' && reason === 'blocked') {
    return (
      'Flow halted on a blocker; inspect the blocker report and resume with ' +
      '`cospan flow continue`.'
    );
  }
  if (isTimeoutReason(reason)) {
    if (target === 'flow') return recovery.note;
    let action = 'before restarting';
    if (recovery.continue) {
      action = recovery.at_timeout_ceiling
        ? `whether to continue within the ${recovery.suggested_timeout} ceiling`
        : 'whether to continue with a larger timeout';
    }
    return `${formatTimeoutActivity(recovery, target)} Ask the user ${action}.`;
  }
  if (status === 'attention') {
    return 'Timeout with a resumable conversation; ask the user whether to continue.';
  }
  return `Job ${status}; inspect the retained report and diagnostics.`;
}

function attachNonDoneObservationFields(snapshot, job, final, status) {
  const reason = job.reason || final.reason || defaultFailureReason(status);
  const packet = diagnosticPacket({ ...job, ...final, reason });
  Object.assign(snapshot, {
    reason,
    summary: nonDoneSummary(status, reason, packet.recovery, job.target),
    conversation_id: job.conversation_id || null,
    model: job.model || null,
    effort: job.effort || null,
    log_state: packet.log_state,
    log_bytes: packet.log_bytes,
    details: {
      diagnostics: job.log_file,
      raw_output: job.events_file || null,
      snapshot: job.progress_file || null,
    },
    recovery: packet.recovery,
  });
  if (status === 'crashed') snapshot.liveness_note = CRASH_SANDBOX_HINT;
}

export function readTerminalObservation(job, status) {
  const final = { ...readFinalStatusMeta(job) };
  if (Number.isFinite(parseTimestamp(job.finished_at))) final.finished_at = job.finished_at;
  const finishedAt = final.finished_at || job.finished_at || null;
  const native = final.native || job.native;
  const endMs = Date.parse(finishedAt) || Date.now();
  const snapshot = {
    job_id: job.id,
    target: job.target,
    readonly: Boolean(job.readonly),
    status,
    started_at: job.started_at,
    finished_at: finishedAt,
    observed_at: new Date().toISOString(),
    elapsed_seconds: Math.max(0, Math.round((endMs - Date.parse(job.started_at)) / 1000)),
    result_file: job.result_file,
    result_available: fileExistsRetry(job.result_file),
    ...(native ? { native } : {}),
    collection: {
      command: `cospan result ${job.id}`,
      instruction:
        'Collect the existing wait session if one is pending; ' +
        'otherwise use `result` for the full output.',
    },
  };
  if (status !== 'done') {
    attachNonDoneObservationFields(snapshot, job, final, status);
  }
  return boundSnapshot(snapshot);
}

function formatStoredJobDeliverable(job, status, body) {
  const accessLabel = job.readonly ? 'readonly' : 'writable';
  let resumeCmd = null;
  try {
    resumeCmd = getHarness(job.target).humanResumeCommand?.(job.conversation_id, job.id) || null;
  } catch {}
  return (
    `# Job ${job.id} (target=${job.target}, ${accessLabel}, status=${status}` +
    (job.reason === PID_REUSED_ERROR.reason ? `, reason=${job.reason}` : '') +
    (job.conversation_id ? `, session=${job.conversation_id}` : '') +
    `)\n` +
    (resumeCmd ? `<!-- interactive_resume: ${resumeCmd} -->\n` : '') +
    `\n` +
    body
  );
}

export function emitDeliverable(content, outputPath = null) {
  if (outputPath) {
    const written = writeOutputFile(outputPath, content);
    process.stderr.write(`[cospan] wrote output to ${written.path} (${written.bytes} bytes)\n`);
    return;
  }
  process.stdout.write(content);
}

function writeStoredJobDeliverable(job, status, body, outputPath = null) {
  emitDeliverable(formatStoredJobDeliverable(job, status, body), outputPath);
  return body.endsWith('\n');
}

function writeMissingResultDiagnostics(job, status) {
  process.stdout.write(
    `Job ${job.id} (${job.target}) finished with status ${status} and no stored result. ` +
      `Log: ${job.log_file}\n`
  );
  process.stdout.write(JSON.stringify(diagnosticPacket(job), null, 2) + '\n');
  if (status === 'crashed') process.stdout.write(`\n${CRASH_SANDBOX_HINT}\n`);
}

export function writeSettledJobResponse(initialJob, status, { outputPath = null } = {}) {
  const job =
    initialJob.status === 'running'
      ? { ...initialJob, ...readFinalStatusMeta(initialJob) }
      : initialJob;
  let body = null;
  if (job.result_file) {
    try {
      body = readTextRetry(job.result_file);
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    }
  }
  let trailingNewline = true;
  if (body !== null) trailingNewline = writeStoredJobDeliverable(job, status, body, outputPath);
  else writeMissingResultDiagnostics(job, status);
  if (status === 'done' && job.warnings) {
    process.stderr.write(
      `Job diagnostics (tail, up to 8192 bytes). Full log: ${job.log_file}\n` +
        `${readTail(job.log_file)}\n`
    );
  }
  return trailingNewline;
}

export function renderJobResponse(
  initial,
  { observeOnly = false, root = repoRoot(), outputPath = null } = {}
) {
  const resolved = resolveJob(initial.id, root);
  let job = resolved.job;
  const jobRoot = resolved.root;
  let outcome = liveJobOutcome(job);
  if (outcome.status === 'running') {
    const snapshot = readObservation(job);
    job = findJob(job.id, jobRoot);
    outcome = liveJobOutcome(job);
    if (outcome.status === 'running') {
      process.stdout.write(JSON.stringify(snapshot) + '\n');
      process.exitCode = 2;
      return;
    }
  }
  const { status } = outcome;
  if (outcome.reason) job = { ...job, ...outcome };
  if (observeOnly) {
    process.stdout.write(JSON.stringify(readTerminalObservation(job, status)) + '\n');
    process.exitCode = JOB_EXIT_CODES[status] ?? 1;
    return;
  }
  writeSettledJobResponse(job, status, { outputPath });
  process.exitCode = JOB_EXIT_CODES[status] ?? 1;
}
