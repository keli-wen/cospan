import {
  cancelHostJob,
  canContinueHostJob,
  continueHostJob,
  hostJobMeta,
  watchJob,
} from '../../job-stream.mjs';

function assistant(job, block, usage = {}) {
  const cacheRead = usage.cached_input_tokens ?? usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? usage.cache_write_input_tokens ?? 0;
  const input = Math.max(0, (usage.input_tokens ?? 0) - (usage.cached_input_tokens ?? 0));
  const output = usage.output_tokens ?? 0;
  return {
    role: 'assistant',
    api: 'cospan',
    provider: job.target,
    model: job.model || job.target,
    content: [block],
    stopReason: block.type === 'toolCall' ? 'toolUse' : 'stop',
    timestamp: Date.now(),
    usage: {
      input,
      output,
      cacheRead,
      cacheWrite,
      totalTokens: input + output + cacheRead + cacheWrite,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function appendResult(turn, id, name, isError, text) {
  turn.append({
    role: 'toolResult',
    toolName: name,
    toolCallId: id,
    isError,
    timestamp: Date.now(),
    content: [{ type: 'text', text }],
  });
}

function appendEvent(turn, job, event, pending) {
  if (event.type === 'activity') {
    turn.setActivity(event.text);
    return;
  }
  if (event.type === 'settled') {
    for (const [id, name] of pending) {
      appendResult(turn, id, name, true, 'Job ended without a result for this call.');
    }
    turn.append(assistant(job, { type: 'text', text: event.report }, event.usage ?? {}));
    return;
  }
  const { id, name, status } = event;
  // A flow step can arrive as a standalone outcome or as an update to a live call.
  if (!pending.has(id)) {
    pending.set(id, name);
    turn.append(assistant(job, { type: 'toolCall', id, name, arguments: event.args ?? {} }));
  }
  if (status === 'running') return;
  const isError = status === 'error';
  const text = [isError ? 'Failed' : 'Done', event.output].filter(Boolean).join('\n');
  appendResult(turn, id, pending.get(id), isError, text);
  pending.delete(id);
}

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
    const pending = new Map();
    let settled = false;
    try {
      for await (const event of watchJob(entry, { signal: turn.signal })) {
        appendEvent(turn, entry.job, event, pending);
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
