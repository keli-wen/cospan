#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

function fakeDelete(id, threadId, home) {
  fs.appendFileSync(path.join(home, 'deletes.log'), `${threadId}\n`);
  const mode = process.env.FAKE_CODEX_DELETE_OUTCOME || 'deleted';
  const fail = (code, message) => ({ id, error: { code, message } });
  switch (mode) {
    case 'already_deleted':
      return fail(-32600, `no rollout found for thread id ${threadId.toUpperCase()}`);
    case 'not_found':
      return fail(-32600, `thread not found: ${threadId}`);
    case 'wrong_uuid':
      return fail(-32600, 'no rollout found for thread id 01234567-89ab-cdef-0123-456789abcdef');
    case 'in_use':
      return fail(-32600, `thread ${threadId} already has an active writer`);
    case 'blocked_by_reference':
      return fail(-32600, `cannot delete thread while attached thread ${threadId}`);
    case 'unsupported':
      return fail(-32601, 'method not found');
    case 'failed':
      return fail(-32603, 'could not delete');
    case 'crash':
      process.exit(7);
      break;
    case 'timeout':
      return null;
    case 'malformed':
      process.stdout.write('{not-json}\n');
      return null;
    case 'wrong_id':
      return { id: String(id), result: {} };
    case 'invalid_result':
      return { id, result: null };
    case 'nonempty_result':
      return { id, result: { deleted: false } };
    default:
      if (process.env.FAKE_CODEX_RECORD_SESSIONS === '1') {
        fs.rmSync(path.join(home, `${threadId}.rollout`), { force: true });
      }
      return { id, result: {} };
  }
}

async function fakeAppServer() {
  const home = process.env.CODEX_HOME;
  if (process.env.FAKE_CODEX_SHUTDOWN_HANG === '1') {
    fs.writeFileSync(path.join(home, 'app-server.pid'), String(process.pid));
  }
  let initialized = false;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    let reply;
    if (method === 'initialize' && params?.capabilities?.experimentalApi === true) {
      const reported = process.env.FAKE_CODEX_REPORTED_HOME ?? home;
      reply = { id, result: reported ? { codexHome: reported } : {} };
    } else if (method === 'initialized') {
      initialized = true;
      fs.appendFileSync(path.join(home, 'initialized.log'), 'initialized\n');
    } else if (method === 'thread/delete' && initialized) {
      reply = fakeDelete(id, params.threadId, home);
    } else {
      reply = { id, error: { code: -32600, message: 'not initialized' } };
    }
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\r\n`);
  }
  if (process.env.FAKE_CODEX_SHUTDOWN_HANG === '1') {
    await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
}

const argv = process.argv.slice(2);
if (argv.includes('--version') || argv.includes('-V')) {
  process.stdout.write('codex-cli 0.167.2-fake\n');
  process.exit(0);
}

if (['app-server', 'delete'].includes(argv[0]) && argv[1] === '--help') {
  const flag = argv[0] === 'app-server' ? '--stdio' : '--force';
  process.stdout.write(process.env.FAKE_CODEX_NO_RETENTION === '1' ? 'Usage\n' : `${flag}\n`);
  process.exit(0);
}

if (argv[0] === 'app-server' && argv[1] === '--stdio') {
  await fakeAppServer();
  process.exit(0);
}

if (argv[0] !== 'exec') {
  process.stderr.write(`fake-codex: unsupported command ${argv[0]}\n`);
  process.exit(2);
}

const isResume = argv[1] === 'resume';
const rest = isResume ? argv.slice(2) : argv.slice(1);
if (rest.includes('--help') || rest.includes('-h')) {
  const flags = isResume
    ? '--json --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox --config --model'
    : '--json --ephemeral --skip-git-repo-check ' +
      '--dangerously-bypass-approvals-and-sandbox --sandbox --config --model';
  process.stdout.write(`${flags}\n`);
  process.exit(0);
}

// Strictly enforce real Codex CLI flag asymmetry: `codex exec resume` rejects `-C` and `-s`!
if (
  isResume &&
  (rest.includes('-C') ||
    rest.includes('--cd') ||
    rest.includes('-s') ||
    rest.includes('--sandbox'))
) {
  process.stderr.write('error: unexpected argument -C/-s found in `codex exec resume`\n');
  process.exit(2);
}

let model = 'default';
let workspace = process.cwd();
let sandbox = 'default';
let bypass = false;
const configs = [];
const positionals = [];

for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (a === '--json' || a === '--skip-git-repo-check' || a === '--ephemeral') continue;
  if (a === '--dangerously-bypass-approvals-and-sandbox') {
    bypass = true;
    continue;
  }
  if (a === '-m' || a === '--model') {
    model = rest[++i] || '';
    continue;
  }
  if (a === '-C' || a === '--cd') {
    workspace = rest[++i] || workspace;
    continue;
  }
  if (a === '-s' || a === '--sandbox') {
    sandbox = rest[++i] || '';
    continue;
  }
  if (a === '-c' || a === '--config') {
    configs.push(rest[++i] || '');
    continue;
  }
  positionals.push(a);
}

let threadId =
  process.env.FAKE_CODEX_THREAD_ID ||
  (process.env.FAKE_CODEX_AUTO_UUID === '1' ? randomUUID() : 'codex-thread-999');
let promptArg;
if (isResume) {
  threadId = positionals[0] || threadId;
  promptArg = positionals[1] || '-';
} else {
  promptArg = positionals[0] || '-';
}

const holdStdinMs = Number(process.env.FAKE_CODEX_HOLD_STDIN_MS || 0);
let prompt;
if (holdStdinMs > 0) {
  const buf = Buffer.alloc(32);
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(0, buf, 0, buf.length, null);
  } catch {}
  prompt = buf.subarray(0, bytesRead).toString('utf8') || 'partial';
  const stdinHolder = spawn(
    process.execPath,
    ['-e', `setTimeout(() => {}, ${Math.round(holdStdinMs)})`],
    {
      cwd: os.tmpdir(),
      detached: true,
      stdio: ['inherit', 'ignore', 'ignore'],
      windowsHide: true,
    }
  );
  stdinHolder.unref();
  if (process.env.FAKE_CODEX_STDIN_HOLDER_PID_FILE) {
    fs.writeFileSync(process.env.FAKE_CODEX_STDIN_HOLDER_PID_FILE, String(stdinHolder.pid));
  }
} else if (process.env.FAKE_CODEX_CLOSE_STDIN_EARLY === '1') {
  try {
    fs.closeSync(0);
  } catch {}
  prompt = 'truncated';
} else {
  prompt = promptArg === '-' ? fs.readFileSync(0, 'utf8') : promptArg;
}
const delayMs = Number(process.env.FAKE_CODEX_DELAY_MS || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.env.FAKE_CODEX_TOUCH_FILE) {
  fs.writeFileSync(
    path.join(workspace, process.env.FAKE_CODEX_TOUCH_FILE),
    'touched by fake-codex\n'
  );
}

if (process.env.FAKE_CODEX_SPAWN_WORKER_PID_FILE) {
  const worker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    cwd: os.tmpdir(),
    stdio: 'ignore',
    windowsHide: true,
  });
  fs.writeFileSync(process.env.FAKE_CODEX_SPAWN_WORKER_PID_FILE, String(worker.pid));
}

if (process.env.FAKE_CODEX_RECORD_SESSIONS === '1' && !rest.includes('--ephemeral')) {
  const home = process.env.CODEX_HOME;
  fs.appendFileSync(path.join(home, 'exec.log'), `${isResume ? 'resume' : 'start'} ${threadId}\n`);
  if (!isResume) fs.writeFileSync(path.join(home, `${threadId}.rollout`), 'fake session\n');
}

process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: threadId }) + '\n');
process.stdout.write(JSON.stringify({ type: 'turn.started' }) + '\n');

if (process.env.FAKE_CODEX_HANG === '1') {
  await sleep(60000);
  process.exit(0);
}

async function writeFlood(stream, bytes) {
  const chunk = Buffer.alloc(1024 * 1024, 0x78);
  stream.on('error', () => process.exit(0));
  for (let sent = 0; sent < bytes; sent += chunk.length) {
    if (!stream.write(chunk)) {
      await new Promise((r) => stream.once('drain', r));
    }
  }
}

const overflowBytes = Number(process.env.FAKE_CODEX_OVERFLOW_BYTES || 0);
const overflowStderrBytes = Number(process.env.FAKE_CODEX_OVERFLOW_STDERR_BYTES || 0);
if (overflowBytes > 0 || overflowStderrBytes > 0) {
  if (overflowBytes > 0) await writeFlood(process.stdout, overflowBytes);
  if (overflowStderrBytes > 0) await writeFlood(process.stderr, overflowStderrBytes);
  process.exit(0);
}

process.stdout.write(
  JSON.stringify({
    type: 'item.completed',
    item: {
      id: 'item_cmd_1',
      type: 'command_execution',
      command: 'git status --short',
      aggregated_output: 'clean',
      exit_code: 0,
      status: 'completed',
    },
  }) + '\n'
);

if (delayMs > 0) await sleep(delayMs);

if (process.env.FAKE_CODEX_FAIL === '1') {
  process.stdout.write(
    JSON.stringify({
      type: 'turn.failed',
      error: { message: 'Simulated codex turn failure' },
    }) + '\n'
  );
  process.exit(1);
}

const text =
  `Status: DONE\ncodex_model=${model} bypass=${bypass} sandbox=${sandbox} ` +
  `resumed=${isResume} thread=${threadId} configs=${configs.join(';')}\nprompt_echo=${prompt}`;

const msgBuf = Buffer.from(
  JSON.stringify({
    type: 'item.completed',
    item: {
      id: 'item_msg_1',
      type: 'agent_message',
      text,
    },
  }) + '\n',
  'utf8'
);

const turnCompletedLine =
  JSON.stringify({
    type: 'turn.completed',
    usage: {
      input_tokens: 100,
      cached_input_tokens: 40,
      cache_write_input_tokens: 0,
      output_tokens: 30,
      reasoning_output_tokens: 10,
    },
  }) + '\n';

const lingerPipeMs = Number(process.env.FAKE_CODEX_LINGER_PIPE_MS || 0);
if (lingerPipeMs > 0) {
  const multiByteIdx = msgBuf.findIndex((b) => b >= 0x80);
  if (multiByteIdx >= 0 && multiByteIdx + 1 < msgBuf.length) {
    process.stdout.write(msgBuf.subarray(0, multiByteIdx + 1));
    await sleep(10);
    process.stdout.write(msgBuf.subarray(multiByteIdx + 1));
  } else {
    process.stdout.write(msgBuf);
  }
  const holder = spawn(
    process.execPath,
    ['-e', `setTimeout(() => {}, ${Math.round(lingerPipeMs)})`],
    {
      cwd: os.tmpdir(),
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true,
    }
  );
  holder.unref();
  if (process.env.FAKE_CODEX_HOLDER_PID_FILE) {
    fs.writeFileSync(process.env.FAKE_CODEX_HOLDER_PID_FILE, String(holder.pid));
  }
  process.stdout.write(turnCompletedLine, () => process.exit(0));
} else {
  process.stdout.write(msgBuf);
  process.stdout.write(turnCompletedLine);
}
