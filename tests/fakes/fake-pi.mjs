#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const VALUE_FLAGS = new Set(['--mode', '--session', '--model', '--thinking', '--tools']);
const BOOL_FLAGS = new Set(['--print', '--no-session', '--no-mcp', '--no-extensions', '--offline']);

function parseFlags(argv) {
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (VALUE_FLAGS.has(flag) && argv[i + 1]) flags.set(flag, argv[++i]);
    else if (BOOL_FLAGS.has(flag)) flags.set(flag, true);
    else throw new Error(`Unexpected Pi argument: ${flag}`);
  }
  if (flags.get('--mode') !== 'json' || !flags.has('--print')) {
    throw new Error('Expected Pi JSON print mode');
  }
  return flags;
}

function emit(type, data) {
  process.stdout.write(JSON.stringify({ type, ...data }) + '\r\n');
}

function emitTool(toolName, file) {
  const toolCallId = `tool-${toolName}`;
  emit('tool_execution_start', { toolCallId, toolName, args: { path: file } });
  emit('tool_execution_end', {
    toolCallId,
    toolName,
    result: { content: [{ type: 'text', text: `fake ${toolName} result` }] },
    isError: false,
  });
}

const argv = process.argv.slice(2);
if (argv[0] === '--print-argv') {
  process.stdout.write(JSON.stringify(argv.slice(1)));
  process.exit(0);
}
if (argv.includes('--help')) {
  for (const flag of ['--offline', '--no-extensions', '--no-mcp']) {
    if (!argv.includes(flag)) throw new Error(`Pi help probe is missing ${flag}`);
  }
  process.stdout.write([...VALUE_FLAGS, ...BOOL_FLAGS].join(' ') + '\n');
  process.exit(0);
}
if (argv[0] === '--version') {
  process.stdout.write('1.12.0-fake\n');
  process.exit(0);
}
const flags = parseFlags(argv);
const prompt = fs.readFileSync(0, 'utf8');
const resume = flags.get('--session');
const noSession = flags.has('--no-session');
const id = resume || randomUUID();
const model = flags.get('--model') ?? 'inherit';
const thinking = flags.get('--thinking') ?? 'inherit';
const tools = flags.get('--tools') ?? 'default';
const failMode = process.env.FAKE_PI_FAIL;
const sessionWriteFailed = failMode === 'session-write';
const cwd = process.cwd();

if (!noSession) emit('session', { version: 3, id, timestamp: new Date().toISOString(), cwd });
const hangAt = process.env.FAKE_PI_HANG_AT;
if (hangAt === 'session') await setTimeout(30_000);
emit('agent_start');
emit('turn_start');
const userMessage = { role: 'user', content: prompt };
emit('message_start', { message: userMessage });
emit('message_end', { message: userMessage });
const pidFile = process.env.FAKE_PI_PID_FILE;
if (pidFile) {
  fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, parent: process.ppid }));
  await setTimeout(30_000);
}

if (!sessionWriteFailed) {
  emitTool('read', 'README.md');
  if (tools === 'default') emitTool('write', 'created.txt');
}

const text =
  `Status: DONE\npi_model=${model} thinking=${thinking} tools=${tools} ` +
  `no_mcp=${flags.has('--no-mcp')} no_extensions=${flags.has('--no-extensions')} ` +
  `no_session=${noSession} offline=${flags.has('--offline')} ` +
  `resumed=${Boolean(resume)} session=${noSession ? 'none' : id} ` +
  `cwd=${cwd}\nprompt_echo=${prompt}`;
let errorMessage;
if (failMode === 'provider') errorMessage = 'Pi model request failed';
if (sessionWriteFailed) errorMessage = 'EACCES: permission denied';
const message = {
  role: 'assistant',
  content: errorMessage ? [] : [{ type: 'text', text }],
  stopReason: errorMessage ? 'error' : 'stop',
  errorMessage,
  usage: { input: 20, output: 12, totalTokens: 32 },
};
emit('message_start', { message: sessionWriteFailed ? message : { role: 'assistant' } });
if (hangAt === 'assistant') await setTimeout(30_000);
if (!errorMessage)
  emit('message_update', { assistantMessageEvent: { type: 'text_delta', delta: text } });
emit('message_end', { message });
if (!sessionWriteFailed) {
  emit('turn_end', { message });
  emit('agent_end', { messages: [message], willRetry: false });
}
if (failMode === 'missing') process.stderr.write('Operation not permitted\n');
else emit('agent_settled', { aborted: false });
