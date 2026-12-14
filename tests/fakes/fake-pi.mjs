#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

// Offline stand-in for the Pi coding agent (pi --mode json). It mirrors the upstream rules the
// driver depends on: only "--flag value" is accepted, provider failures still exit 0, and the
// JSONL stream ends with agent_settled.
const HELP_TEXT = [
  'pi - AI coding assistant',
  '  --provider --model --mode --print -p --continue --session --session-id --session-dir',
  '  --no-session --tools --exclude-tools --thinking --no-mcp --approve --no-approve',
  '  --no-context-files --version',
].join('\n');

const VALUE_FLAGS = new Set([
  '--provider',
  '--model',
  '--mode',
  '--session-id',
  '--session-dir',
  '--tools',
  '--exclude-tools',
  '--thinking',
]);
const BOOL_FLAGS = new Set([
  '--print',
  '-p',
  '--no-session',
  '--no-mcp',
  '--approve',
  '--no-approve',
  '--no-context-files',
]);

function fail(message) {
  process.stderr.write('Error: ' + message + '\n');
  process.exit(1);
}

const argv = process.argv.slice(2);
if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write('1.10.0-fake\n');
  process.exit(0);
}
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(HELP_TEXT + '\n');
  process.exit(0);
}

const flags = { values: {}, bools: new Set(), positional: [] };
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (VALUE_FLAGS.has(arg)) {
    const value = argv[++i];
    if (value === undefined || value.startsWith('-')) fail('Missing value for ' + arg);
    flags.values[arg] = value;
  } else if (BOOL_FLAGS.has(arg)) {
    flags.bools.add(arg);
  } else if (arg.startsWith('-')) {
    // Upstream rejects every --flag=value form.
    fail('Unknown option: ' + arg.split('=')[0]);
  } else {
    flags.positional.push(arg);
  }
}

if (process.env.FAKE_PI_UNAUTH === '1') fail('No API key found for the selected model.');

const prompt = fs.readFileSync(0, 'utf8');
const sessionId = flags.values['--session-id'] || 'pi-sess-999';
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n');
emit({
  type: 'session',
  version: 3,
  id: sessionId,
  timestamp: new Date().toISOString(),
  cwd: process.cwd(),
});
if (!prompt.trim() && flags.positional.length === 0) process.exit(0);

const tools = flags.values['--tools'] || 'default';
const summary =
  'Status: DONE\npi_model=' +
  (flags.values['--model'] || 'inherit') +
  ' thinking=' +
  (flags.values['--thinking'] || 'inherit') +
  ' tools=' +
  tools +
  ' mcp=' +
  !flags.bools.has('--no-mcp') +
  ' approve=' +
  (flags.bools.has('--no-approve') ? 'off' : 'on') +
  ' session_mode=' +
  (flags.bools.has('--no-session') ? 'none' : 'saved') +
  ' resumed=' +
  Boolean(flags.values['--session-id']) +
  ' session=' +
  sessionId +
  '\nprompt_echo=' +
  prompt;

const usage = { input: 10, output: 4, totalTokens: 14 };
const assistant = (stopReason, content, extra = {}) => ({
  role: 'assistant',
  content,
  stopReason,
  usage,
  ...extra,
});
const text = (value) => [{ type: 'text', text: value }];

emit({ type: 'agent_start' });
emit({ type: 'turn_start' });
emit({ type: 'message_start', message: { role: 'user', content: prompt } });
emit({ type: 'message_end', message: { role: 'user', content: prompt } });
emit({ type: 'entry_appended', entry: { note: 'unknown extension event' } });

if (process.env.FAKE_PI_TOUCH_FILE) {
  const file = process.env.FAKE_PI_TOUCH_FILE;
  const allowed = tools === 'default' || tools.split(',').includes('write');
  const args = { path: file, content: 'touched by fake-pi\n' };
  emit({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'write', args });
  if (allowed) fs.writeFileSync(path.join(process.cwd(), file), args.content);
  emit({
    type: 'tool_execution_end',
    toolCallId: 'tc-1',
    toolName: 'write',
    result: { content: text(allowed ? 'ok' : 'tool not available') },
    isError: !allowed,
  });
}

const scenario = process.env.FAKE_PI_SCENARIO || 'ok';
emit({ type: 'message_start', message: assistant('pending', []) });
if (scenario === 'provider_error') {
  const errorMessage = '401: {"message":"mock invalid api key"}';
  emit({ type: 'message_end', message: assistant('error', [], { errorMessage }) });
  emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage });
  emit({ type: 'auto_retry_end', success: false, attempt: 3, finalError: errorMessage });
} else if (scenario === 'length') {
  emit({ type: 'message_end', message: assistant('length', text('partial reply')) });
} else if (scenario === 'tool_use_only') {
  emit({ type: 'message_end', message: assistant('toolUse', text('calling a tool')) });
} else if (scenario === 'aborted') {
  emit({ type: 'message_end', message: assistant('aborted', text('partial')) });
} else {
  const mid = Math.floor(summary.length / 2);
  for (const delta of [summary.slice(0, mid), summary.slice(mid)]) {
    emit({
      type: 'message_update',
      usage,
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta },
    });
  }
  emit({ type: 'message_end', message: assistant('stop', text(summary)) });
}
if (scenario === 'no_settle') process.exit(0);
emit({ type: 'turn_end', message: assistant('stop', []), toolResults: [] });
emit({ type: 'agent_end', messages: [], willRetry: false });
emit({ type: 'agent_settled', aborted: scenario === 'aborted' });
process.exit(0);
