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

export function appendEvent(turn, job, event) {
  if (event.type === 'activity') {
    turn.setActivity(event.text);
    return;
  }
  if (event.type === 'settled') {
    turn.append(assistant(job, { type: 'text', text: event.report }, event.usage ?? {}));
    return;
  }
  const { id, name, status } = event;
  // Flow trace entries are standalone outcomes, not separate tool start/end events.
  if (event.type === 'flow_step' || status === 'running') {
    turn.append(assistant(job, { type: 'toolCall', id, name, arguments: event.args ?? {} }));
  }
  if (status === 'running') return;
  const isError = status === 'error';
  const text = [isError ? 'Failed' : 'Done', event.output].filter(Boolean).join('\n');
  turn.append({
    role: 'toolResult',
    toolName: name,
    toolCallId: id,
    isError,
    timestamp: Date.now(),
    content: [{ type: 'text', text }],
  });
}
