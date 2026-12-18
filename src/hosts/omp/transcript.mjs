import fs from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { getDriver } from '../../runtime/drivers/index.mjs';
import { createParser, excerpt } from '../../runtime/observation.mjs';
import { readObservation } from '../../runtime/jobs/diagnostics.mjs';
import { readBoardJobDetail } from '../sidebar/state.mjs';

const SECRET =
  /api[-_ ]?key|pass(?:word|wd)|secret|token|authorization|bearer\s|cookie|credential|private.key|:\/\/[^\s/]+@|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|AIza|xox[baprs]-|eyJ)[\w.-]{10,}/i;
const SHELL = /^(bash|shell|run_command|command_execution|run_terminal_cmd)$/iu;

function preview(text) {
  const line = stripVTControlCharacters(text).replace(/\s+/gu, ' ').trim();
  return SECRET.test(line) ? '[redacted]' : excerpt(line, 180).text;
}

function toolArgs(item) {
  const input = item.input_preview;
  if (!input) return {};
  const shell = SHELL.test(item.tool);
  if (shell && !input.startsWith('{')) return { command: preview(input) };
  // Use only allowlisted fields: a file write, MCP request or truncated JSON may contain secrets.
  let args;
  try {
    args = JSON.parse(input);
  } catch {
    return {};
  }
  const keys = shell
    ? ['command', 'CommandLine', 'command_line', 'commandLine']
    : ['path', 'Path', 'file_path', 'AbsolutePath', 'TargetFile'];
  const value = keys.map((key) => args?.[key]).find((field) => typeof field === 'string');
  return typeof value === 'string' ? { [shell ? 'command' : 'path']: preview(value) } : {};
}

function toolOutput(item, args) {
  const label = item.status === 'error' ? 'Failed' : 'Done';
  // Never copy read_file output, structured payloads or credential-bearing command output.
  if (
    !args.command ||
    /\[redacted\]|\b(?:env|cat|printenv|set|export|security|pass)\b/.test(args.command)
  ) {
    return label;
  }
  const text = item.output_preview;
  if (!text || /^[{[]/.test(text) || text.includes('-----BEGIN')) return label;
  return [label, ...text.split('\n', 6).map(preview)].join('\n');
}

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

export function appendReport(turn, job, text) {
  turn.append(assistant(job, { type: 'text', text }, job.usage));
}

function toolRecorder(turn, job) {
  const calls = new Map();
  return (item) => {
    let call = calls.get(item.key);
    if (call?.done) return;
    if (!call) {
      const id = `${job.id}:${calls.size}`;
      const args = toolArgs(item);
      call = { id, args, name: item.tool };
      calls.set(item.key, call);
      turn.append(assistant(job, { type: 'toolCall', id, name: item.tool, arguments: args }));
    }
    if (item.status === 'done' || item.status === 'error') {
      call.done = true;
      turn.append({
        role: 'toolResult',
        toolName: call.name,
        toolCallId: call.id,
        isError: item.status === 'error',
        timestamp: Date.now(),
        content: [{ type: 'text', text: toolOutput(item, call.args) }],
      });
    }
  };
}

function flowProgress(turn, job, root) {
  const record = toolRecorder(turn, job);
  return {
    async drain(finished) {
      if (!finished) {
        const { phase } = readObservation(job);
        turn.setActivity(phase || job.id);
        return;
      }
      const { flow_graph: graph } = readBoardJobDetail(root, job.id);
      for (const [index, step] of (graph?.steps || []).entries()) {
        record({
          key: index,
          tool: [step.stage, step.role].filter(Boolean).join(':') || 'flow',
          status: step.status === 'done' ? 'done' : 'error',
        });
      }
    },
    close() {
      turn.setActivity('');
    },
  };
}

// The CLI removes successful progress snapshots. Replay its retained append-only NDJSON
// through the same five drivers, including for jobs already complete at attachment time.
export function transcript(turn, job, root) {
  if (job.target === 'flow') return flowProgress(turn, job, root);
  const session = getDriver(job.target).createStreamSession();
  const record = toolRecorder(turn, job);
  let current = job.id,
    shown,
    fd;
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const parser = createParser((event) => {
    session.acceptEvent(event);
    const snapshot = session.snapshot({ includeKeys: true });
    for (const item of snapshot.recent_activities) record(item);
    const latest = snapshot.recent_activities.at(-1);
    if (snapshot.phase === 'responding' && snapshot.latest_text) {
      current = preview(snapshot.latest_text.text.slice(-140));
    } else if (latest) {
      current = latest.tool;
    }
  }, session.warn);
  return {
    async drain(finished) {
      if (fd === undefined) {
        try {
          fd = fs.openSync(job.events_file, 'r');
        } catch (error) {
          if (error.code === 'ENOENT') return;
          throw error;
        }
      }
      let size;
      while ((size = fs.readSync(fd, buffer, 0, buffer.length, null))) {
        parser.write(buffer.subarray(0, size));
        if (size === buffer.length) await yieldToHost();
        turn.signal.throwIfAborted();
      }
      if (finished) parser.end();
      else if (current !== shown) {
        shown = current;
        turn.setActivity(current);
      }
    },
    close() {
      if (fd !== undefined) fs.closeSync(fd);
      turn.setActivity('');
    },
  };
}
