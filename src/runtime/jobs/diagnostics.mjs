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

export function isPermissionDeniedReason(reason) {
  return reason === 'permission_denied';
}

export function redactPermissionDeniedSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  return {
    ...snapshot,
    recent_activities: [],
    touched_files: [],
    latest_text: null,
    redacted: true,
  };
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

function formatFlowRerunTarget(job) {
  const raw = String(job.flow_specifier || job.model || '<flow-name>');
  return /\s/u.test(raw) ? JSON.stringify(raw) : raw;
}

function buildFlowRecoveryHint(job) {
  const flowTarget = formatFlowRerunTarget(job);
  if (isTimeoutReason(job.reason)) {
    const { suggested, atCeiling } = computeSuggestedTimeout(job);
    return {
      inspect: `git status --short; git diff; cospan flow trace ${job.id}`,
      requires_user_confirmation: true,
      suggested_timeout: suggested,
      at_timeout_ceiling: atCeiling,
      continue: `cospan flow continue ${job.id} --timeout ${suggested}`,
      restart: null,
      rerun: `cospan flow ${flowTarget} --timeout ${suggested} --prompt "..."`,
      note: atCeiling
        ? `Flow timed out at the ${MAX_BACKGROUND_TIMEOUT} hard ceiling; inspect workspace ` +
          `changes and \`cospan flow trace ${job.id}\`, then resume with ` +
          `\`cospan flow continue ${job.id}\` or rerun.`
        : `Flow timed out; inspect workspace changes and \`cospan flow trace ${job.id}\`, ` +
          `then resume with \`cospan flow continue ${job.id} --timeout ${suggested}\` or rerun.`,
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

export function timeoutRecovery(job) {
  if (job.target === 'flow') return buildFlowRecoveryHint(job);
  const { suggested, atCeiling } = computeSuggestedTimeout(job);
  const hasConv = Boolean(job.conversation_id);
  return {
    inspect: 'git status --short; git diff; git diff --cached',
    requires_user_confirmation: true,
    suggested_timeout: suggested,
    at_timeout_ceiling: atCeiling,
    continue: hasConv
      ? `cospan continue --id ${job.id} --timeout ${suggested} ` +
        '--prompt "Continue after inspecting partial workspace changes"'
      : null,
    restart: `cospan restart ${job.id} --timeout ${suggested}`,
    note: formatSendTimeoutNote(hasConv, { suggested, atCeiling }),
  };
}

function computeLogState(logBytes) {
  if (logBytes === null) return 'missing';
  return logBytes === 0 ? 'empty' : 'present';
}

function buildPermissionDeniedRecovery(job) {
  const hasConv = Boolean(job.conversation_id);
  return {
    inspect: `cospan observe ${job.id}`,
    requires_user_confirmation: true,
    continue: hasConv ? `cospan continue --id ${job.id} --prompt "..."` : null,
    restart: `cospan restart ${job.id}`,
    note: hasConv
      ? 'Permissions blocked one or more actions; do not retry automatically or broaden ' +
        'permissions without user approval. Check permissions and sandbox settings with the ' +
        'user before continuing this session.'
      : 'Permissions blocked one or more actions and no resumable conversation ID is available; ' +
        'do not retry automatically or broaden permissions without user approval. Check ' +
        'permissions and sandbox settings with the user before restarting.',
  };
}

function buildRecoveryHint(job) {
  if (job.target === 'flow') return buildFlowRecoveryHint(job);
  if (isTimeoutReason(job.reason)) return timeoutRecovery(job);
  if (isPermissionDeniedReason(job.reason)) return buildPermissionDeniedRecovery(job);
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
    ...(job.permissions ? { permissions: job.permissions } : {}),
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
  let snapshot = {
    recent_activities: [],
    latest_text: null,
    last_event_at: null,
    warnings: ['No activity record is available for this job yet.'],
  };
  try {
    snapshot = JSON.parse(readTextRetry(job.progress_file));
  } catch {}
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

function nonDoneSummary(status, reason) {
  if (status === 'attention' && reason === 'blocked') {
    return (
      'Flow halted on a blocker; inspect the blocker report and resume with ' +
      '`cospan flow continue`.'
    );
  }
  if (isPermissionDeniedReason(reason)) {
    return status === 'attention'
      ? 'Permission denial with a resumable conversation; check permissions with the user ' +
          'before continuing.'
      : 'Permission denial without a resumable conversation; check permissions with the user ' +
          'before retrying.';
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
    summary: nonDoneSummary(status, reason),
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
  let final = {};
  try {
    final = JSON.parse(readTextRetry(job.result_file + '.status.json'));
  } catch {}
  const finishedAt = job.finished_at || final.finished_at || null;
  const native = final.native || job.native;
  const endMs = Date.parse(finishedAt) || Date.now();
  const snapshot = {
    job_id: job.id,
    target: job.target,
    readonly: Boolean(job.readonly),
    ...(job.permissions ? { permissions: job.permissions } : {}),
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
    (job.reason === PID_REUSED_ERROR.reason || isPermissionDeniedReason(job.reason)
      ? `, reason=${job.reason}`
      : '') +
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
