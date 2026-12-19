import {
  cancelHostJob,
  canContinueHostJob,
  continueHostJob,
  hostJobMeta,
  watchJob,
} from '../../job-stream.mjs';
import { appendEvent } from './transcript.mjs';

function agentSpec(job) {
  const meta = hostJobMeta(job);
  const title = meta.task.match(/[a-z][a-z0-9]*/giu)?.slice(0, 3) || [];
  const name = [job.target, ...title].map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return { ...meta, name: name.slice(0, 36), agent: `cospan:${job.target}` };
}

function parentReport(turn, id, event, mirrored) {
  const summary = `Cospan ${id}: ${event.status}`;
  if (event.status !== 'done') {
    throw new Error(`${summary}. ${event.reason || event.report.slice(0, 240)}`);
  }
  // For a Skill dispatch, cospan_wait is already delivering the report to the caller.
  return mirrored ? `${summary}. Report in history://${turn.id}.` : event.report;
}

export function startAgent(ctx, initial, session, { mirrored, track, settle, release }) {
  let current = initial;
  const spec = agentSpec(initial.job);
  if (canContinueHostJob(initial.job)) {
    spec.onFollowUp = async (message, turn) => {
      turn.signal.throwIfAborted();
      if (!message.operator) {
        turn.append({ role: 'user', content: message.text, timestamp: Date.now() });
      }
      // Don't abort the launcher: we need the new job ID to honor an immediate Stop.
      current = await continueHostJob(current, message.text, { host: 'omp', session });
      track(current);
      return run(turn, false);
    };
  }

  async function run(turn, passive) {
    const entry = current;
    const { id } = entry.job;
    let settled = false;
    try {
      for await (const event of watchJob(entry, { signal: turn.signal })) {
        appendEvent(turn, entry.job, event);
        if (event.type === 'settled') {
          settled = true;
          settle(entry);
          return parentReport(turn, id, event, passive);
        }
      }
    } catch (error) {
      if (settled || turn.isShutdown()) throw error;
      if (turn.signal.aborted) {
        const result = await cancelHostJob(entry);
        if (result.ok) {
          settle(entry);
          throw error;
        }
        // The aborted turn may be gone. Keep the still-running job recoverable.
        ctx.ui.notify(`Cospan ${id}: ${result.message} Retry /cospan attach ${id}`, 'error');
        release(entry);
        throw new Error(result.message, { cause: error });
      }
      release(entry);
      throw error;
    } finally {
      turn.setActivity('');
    }
  }
  return ctx.startAgent(spec, (turn) => run(turn, mirrored));
}
