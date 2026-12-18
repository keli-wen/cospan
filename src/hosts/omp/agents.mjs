import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveCospanBinPath } from '../../runtime/targets/package-bin.mjs';
import { workspaceTrajectoryDir } from '../../runtime/targets/config.mjs';
import { liveJobStatus, lookupJob, repoRoot } from '../../runtime/jobs/store.mjs';
import { readTextRetry } from '../../runtime/jobs/state-lock.mjs';
import { excerpt } from '../../runtime/observation.mjs';
import { boardSpecMeta } from '../sidebar/board-spec.mjs';
import { trajectoryHeaders } from '../sidebar/global-index.mjs';
import { cancelBoardJob } from '../sidebar/state.mjs';
import { appendReport, transcript } from './transcript.mjs';

// omp can be a standalone Bun executable. Run the packaged CLI with Node, not process.execPath.
// Let the CLI apply all configured defaults, permission checks and continuation inheritance.
export async function dispatch(cwd, session, args, text) {
  const stdout = await new Promise((resolve, reject) => {
    const env = { ...process.env, COSPAN_CALLER_HOST: 'omp', COSPAN_CALLER_SESSION_ID: session };
    const argv = [resolveCospanBinPath(), ...args, '--stdin', '--json'];
    const child = execFile('node', argv, { cwd, env, windowsHide: true }, (err, out, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(out);
    });
    child.stdin.on('error', (err) => {
      if (err.code !== 'EPIPE') reject(err);
    });
    child.stdin.end(text);
  });
  const id = JSON.parse(stdout).job_id;
  if (!id) throw new Error('Cospan returned no job ID');
  const found = lookupJob(id, repoRoot(cwd));
  if (!found) throw new Error(`Cospan started ${id}, but its trajectory is unavailable`);
  return found;
}

function reportFor(job, status) {
  try {
    const body = readTextRetry(job.result_file).trimEnd();
    // recordWorkerFailure appends a diagnostic JSON packet containing raw tool previews.
    // Keep the human-readable error, not a second copy of the private snapshot.
    return status === 'done' || job.reason === 'blocked' ? body : body.split(/\n\n\{/u, 1)[0];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (status === 'done') {
      throw new Error(`Missing Cospan result for ${job.id}`, { cause: error });
    }
    return `${job.id}: ${job.reason || status}`;
  }
}

async function observe(turn, { job, root }, mirrored, onSettled) {
  const dir = workspaceTrajectoryDir(root);
  const view = transcript(turn, job, root);
  try {
    for (;;) {
      turn.signal.throwIfAborted();
      const current = trajectoryHeaders(dir).find((row) => row.id === job.id);
      if (!current) throw new Error(`Cospan job ${job.id} is no longer available`);
      const status = liveJobStatus(current);
      await view.drain(status !== 'running');
      turn.signal.throwIfAborted();
      if (status !== 'running') {
        const text = reportFor(current, status);
        appendReport(turn, current, text);
        onSettled();
        const summary = `Cospan ${job.id}: ${status}`;
        if (status !== 'done')
          throw new Error(`${summary}. ${current.reason || text.slice(0, 240)}`);
        // For a Skill dispatch, cospan_wait is already delivering the report to the caller.
        return mirrored ? `${summary}. Report in history://${turn.id}.` : text;
      }
      await delay(200, undefined, { signal: turn.signal });
    }
  } finally {
    view.close();
  }
}

function agentSpec(job) {
  const task = boardSpecMeta(job)?.prompt_preview || job.model || job.id;
  const title = task.match(/[a-z][a-z0-9]*/giu)?.slice(0, 3) || [];
  const name = [job.target, ...title].map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return {
    name: name.slice(0, 36),
    agent: `cospan:${job.target}`,
    model: job.model || job.target,
    task,
    description: excerpt(task, 140).text,
  };
}

export function startAgent(ctx, initial, session, { mirrored, track, settle, release }) {
  let current = initial;
  const spec = agentSpec(initial.job);
  if (initial.job.target !== 'flow') {
    spec.onFollowUp = async (message, turn) => {
      turn.signal.throwIfAborted();
      if (!message.operator) {
        turn.append({ role: 'user', content: message.text, timestamp: Date.now() });
      }
      // Don't abort the short launcher: once it has a job ID, observe can cancel the real worker.
      const next = await dispatch(
        current.root,
        session,
        ['continue', '--id', current.job.id],
        message.text
      );
      current = next;
      track(next);
      return run(turn, false);
    };
  }
  async function run(turn, passive) {
    const entry = current;
    let settled = false;
    const finish = () => {
      settled = true;
      settle(entry);
    };
    try {
      return await observe(turn, entry, passive, finish);
    } catch (error) {
      if (settled || turn.isShutdown()) throw error;
      const { job, root } = entry;
      if (turn.signal.aborted) {
        const result = await cancelBoardJob(root, job.id, { includeFlowRepos: true });
        if (result.ok) {
          finish();
          throw error;
        }
        // omp may have discarded the aborted turn already. Keep the job recoverable.
        ctx.ui.notify(
          `Cospan ${job.id}: ${result.message} Retry /cospan attach ${job.id}`,
          'error'
        );
        release(entry);
        throw new Error(result.message, { cause: error });
      }
      release(entry);
      throw error;
    }
  }
  return ctx.startAgent(spec, (turn) => run(turn, mirrored));
}
