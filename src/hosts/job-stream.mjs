// Host-facing projections only. Agent tools keep using the bounded observe/wait contracts.
import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { getHarness } from '../runtime/harnesses/index.mjs';
import { readFlowGraph } from '../runtime/flow/board-graph.mjs';
import { readObservation } from '../runtime/jobs/diagnostics.mjs';
import { readTextRetry } from '../runtime/jobs/state-lock.mjs';
import {
  inspectWorker,
  lookupJob,
  liveJobOutcome,
  readFinalStatusMeta,
  repoRoot,
} from '../runtime/jobs/store.mjs';
import { createParser, excerpt } from '../runtime/observation.mjs';
import { workspaceTrajectoryDir } from '../runtime/targets/config.mjs';
import { resolveCospanBinPath } from '../runtime/targets/package-bin.mjs';
import { boardSpecMeta } from './sidebar/board-spec.mjs';
import { trajectoryHeaders } from './sidebar/global-index.mjs';
import { cancelBoardJob } from './sidebar/state.mjs';

export { listActiveTargetIds as listHostTargets } from '../runtime/harnesses/index.mjs';
export { callerSessionFor } from './sidebar/board-spec.mjs';

export function lookupHostJob(id, cwd) {
  return lookupJob(id, repoRoot(cwd));
}

export function hostJobMeta(job) {
  const task = boardSpecMeta(job)?.prompt_preview || job.model || job.id;
  return { task, description: excerpt(task, 140).text, model: job.model || job.target };
}

// The host may be a standalone Bun executable. Use Node and the packaged CLI so config,
// permissions and continuation inheritance are identical to an ordinary CLI dispatch.
async function launch(cwd, args, prompt, { host, session }) {
  const stdout = await new Promise((resolve, reject) => {
    const env = { ...process.env, COSPAN_CALLER_HOST: host, COSPAN_CALLER_SESSION_ID: session };
    const argv = [resolveCospanBinPath(), ...args, '--stdin', '--json'];
    const child = execFile('node', argv, { cwd, env, windowsHide: true }, (err, out, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(out);
    });
    child.stdin.on('error', (err) => {
      if (err.code !== 'EPIPE') reject(err);
    });
    child.stdin.end(prompt);
  });
  const id = JSON.parse(stdout).job_id;
  if (!id) throw new Error('Cospan returned no job ID');
  const found = lookupHostJob(id, cwd);
  if (!found) throw new Error(`Cospan started ${id}, but its trajectory is unavailable`);
  return found;
}

export function dispatchHostJob(target, prompt, options) {
  return launch(options.cwd, ['send', '--to', target, ...(options.flags ?? [])], prompt, options);
}

export function canContinueHostJob(job) {
  return job.target !== 'flow';
}

export async function continueHostJob({ job, root }, prompt, options) {
  if (!canContinueHostJob(job)) throw new Error('Flow jobs cannot be continued');
  return launch(root, ['continue', '--id', job.id], prompt, options);
}

export function cancelHostJob({ job, root }) {
  return cancelBoardJob(root, job.id, { includeFlowRepos: true });
}

const SECRET =
  /api[-_ ]?key|pass(?:word|wd)|secret|token|authorization|bearer\s|cookie|credential|private.key|:\/\/[^\s/]+@|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|AIza|xox[baprs]-|eyJ)[\w.-]{10,}|-----BEGIN |--user\b|(?:^|\s)-u\s/iu;
const SHELL = /^(bash|shell|run_command|command_execution|run_terminal_cmd)$/iu;

function preview(text) {
  const line = stripVTControlCharacters(text).replace(/\s+/gu, ' ').trim();
  return SECRET.test(line) ? '[redacted]' : excerpt(line, 180).text;
}

function toolArgs(item) {
  if (!item.input_preview || item.input_truncated) return {};
  const input = item.input_preview.trim();
  const shell = SHELL.test(item.tool);
  if (shell && !/^[{[]/u.test(input)) return { command: preview(input) };
  // Never pass through arbitrary tool payloads, even when JSON parsing fails.
  let args;
  try {
    args = JSON.parse(input);
  } catch {
    return {};
  }
  const keys = shell
    ? ['command', 'CommandLine', 'command_line', 'commandLine']
    : ['path', 'Path', 'file_path', 'AbsolutePath', 'TargetFile'];
  for (const key of keys) {
    if (typeof args?.[key] === 'string')
      return { [shell ? 'command' : 'path']: preview(args[key]) };
  }
  return {};
}

function toolOutput(item, { command }) {
  // File bodies, environment dumps, structured output and credential-bearing commands stay local.
  const text = item.output_preview?.trim();
  if (!text || !command || /^[{[]/u.test(text)) return '';
  if (/\[redacted\]|\b(?:env|cat|printenv|set|export|security|pass)\b/iu.test(command)) return '';
  if (SECRET.test(stripVTControlCharacters(text))) return '[redacted]';
  return text.split('\n', 6).map(preview).join('\n');
}

function toolRecorder(jobId, events) {
  // Some adapters only send a completion. Synthesize its start and coalesce repeated updates.
  const calls = new Map();
  return (item) => {
    let call = calls.get(item.key);
    if (call === null) return;
    if (!call) {
      call = { id: `${jobId}:${calls.size}`, name: item.tool, args: toolArgs(item) };
      calls.set(item.key, call);
      events.push({ type: 'tool', status: 'running', ...call });
    }
    if (item.status !== 'done' && item.status !== 'error') return;
    calls.set(item.key, null);
    events.push({
      type: 'tool',
      id: call.id,
      name: call.name,
      status: item.status,
      output: toolOutput(item, call.args),
    });
  };
}

// Replay the retained NDJSON, not the disposable progress snapshot. Drain in chunks so a
// late attachment to a large job does not buffer the whole transcript or block the host.
function workerStream(job) {
  const events = [];
  const session = getHarness(job.target).createStreamSession({
    onActivity: toolRecorder(job.id, events),
  });
  const parser = createParser((event) => session.acceptEvent(event), session.warn);
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let file;
  return {
    async *drain(finished, signal) {
      if (!file) {
        try {
          file = await open(job.events_file, 'r');
        } catch (error) {
          if (error.code === 'ENOENT') return;
          throw error;
        }
      }
      let changed = false;
      for (;;) {
        signal?.throwIfAborted();
        const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        parser.write(buffer.subarray(0, bytesRead));
        changed = true;
        yield* events;
        events.length = 0;
      }
      if (finished) {
        parser.end();
        yield* events;
      } else if (changed) {
        const { phase, latest_text: latest, recent_activities: tools } = session.snapshot();
        const text =
          phase === 'responding' && latest
            ? preview(latest.text.slice(-140))
            : tools.at(-1)?.tool || job.id;
        yield { type: 'activity', text };
      }
    },
    close: () => file?.close(),
  };
}

function* flowEvents(job, status) {
  if (status === 'running') {
    // Reuse the known status. The CLI's default observation also validates process identity.
    const { phase } = readObservation(job, status);
    yield { type: 'activity', text: phase || job.id };
    return;
  }
  // Same trace projection as the board, without loading logs, plans or live diagnostics.
  for (const [index, step] of readFlowGraph({ job }).steps.entries()) {
    const name = [step.stage, step.role].filter(Boolean).join(':') || 'flow';
    const state = ['running', 'done'].includes(step.status) ? step.status : 'error';
    yield { type: 'flow_step', id: `${job.id}:${index}`, name, status: state };
  }
}

function reportFor(job) {
  try {
    const body = readTextRetry(job.result_file).trimEnd();
    // Only worker failures have an appended diagnostic packet. A blocked flow can contain JSON.
    return job.status === 'done' || job.reason === 'blocked' ? body : body.split(/\n\n\{/u, 1)[0];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (job.status === 'done') {
      throw new Error(`Missing Cospan result for ${job.id}`, { cause: error });
    }
    return `${job.id}: ${job.error || job.reason || job.status}`;
  }
}

function currentRecord(dir, id) {
  const current = trajectoryHeaders(dir).find((row) => row.id === id);
  if (!current) throw new Error(`Cospan job ${id} is no longer available`);
  return current;
}

async function settledEvent(dir, current, outcome, signal) {
  // The status sidecar can become visible before the state update. Wait in that
  // gap for usage; a worker that exits before updating state must not strand a watcher.
  if (current.status === 'running') {
    const final = readFinalStatusMeta(current);
    if (final) {
      for (let i = 0; i < 12 && current.status === 'running'; i++) {
        await delay(25, undefined, { signal });
        current = currentRecord(dir, current.id);
      }
    }
    if (current.status === 'running') current = { ...current, ...outcome, ...final };
  }
  return {
    type: 'settled',
    status: current.status,
    reason: current.reason ?? null,
    usage: current.usage ?? null,
    report: reportFor(current),
  };
}

/** Yield JSON-safe activity, paired tool events, flow steps and one settled report.
 * Aborting the watch detaches only. To stop the worker, call cancelHostJob explicitly. */
export async function* watchJob({ job, root }, { signal, pollMs = 200 } = {}) {
  const dir = workspaceTrajectoryDir(root);
  const worker = job.target === 'flow' ? null : workerStream(job);
  let lastActivity;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const current = currentRecord(dir, job.id);
      // Keep the stream responsive while the PID probe succeeds. Windows EPERM
      // still needs an inspection to distinguish a missing worker from denied access.
      const inspection =
        current.status === 'running'
          ? inspectWorker(current, undefined, { checkIdentity: false })
          : null;
      const outcome = liveJobOutcome(current, inspection);
      const { status } = outcome;
      const finished = status !== 'running';
      const events = worker ? worker.drain(finished, signal) : flowEvents(current, status);
      for await (const event of events) {
        signal?.throwIfAborted();
        if (event.type === 'activity' && event.text === lastActivity) continue;
        if (event.type === 'activity') lastActivity = event.text;
        yield event;
      }
      signal?.throwIfAborted();
      if (finished) {
        yield await settledEvent(dir, current, outcome, signal);
        return;
      }
      await delay(pollMs, undefined, { signal });
    }
  } finally {
    await worker?.close();
  }
}
