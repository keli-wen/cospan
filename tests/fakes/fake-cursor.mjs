#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

// Mirrors the Cursor Agent CLI headless contract:
// https://cursor.com/docs/cli/headless + /cli/reference/output-format
const HELP_TEXT = [
  '-p --print --output-format text json stream-json --stream-partial-output',
  '--resume --continue --model --list-models --mode --plan --ask --force --yolo -f',
  '--sandbox --workspace --trust --approve-mcps --api-key --worktree --plugin-dir',
  'agent create-chat resume ls status about models mcp sandbox worker acp update',
].join(' ');

function parseFakeCursorArgs(argv) {
  const state = {
    isPrint: false,
    format: 'text',
    workspace: process.cwd(),
    resumeId: null,
    model: 'inherit',
    mode: 'agent',
    force: false,
    sandbox: 'default',
    trust: false,
    partial: false,
    promptArg: null,
  };

  const valueFlags = {
    '--output-format': (v) => (state.format = v),
    '--resume': (v) => (state.resumeId = v || 'last'),
    '--model': (v) => (state.model = v),
    '--mode': (v) => (state.mode = v),
    '--sandbox': (v) => (state.sandbox = v),
    '--workspace': (v) => (state.workspace = v),
    '--api-key': (v) => (state.apiKey = v),
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-p' || a === '--print') state.isPrint = true;
    else if (a === '--force' || a === '--yolo' || a === '-f') state.force = true;
    else if (a === '--trust') state.trust = true;
    else if (a === '--plan') state.mode = 'plan';
    else if (a === '--continue') state.resumeId = 'last';
    else if (a === '--stream-partial-output') state.partial = true;
    else if (valueFlags[a]) {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        valueFlags[a](next);
        i += 1;
      } else if (a === '--resume') state.resumeId = 'last';
    } else if (!a.startsWith('-')) state.promptArg = a;
  }
  return state;
}

const argv = process.argv.slice(2);
if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write('2026.12.04-fake (Cursor Agent CLI)\n');
  process.exit(0);
}
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(`${HELP_TEXT}\n`);
  process.exit(0);
}
if (argv.includes('--list-models') || argv.includes('models')) {
  process.stdout.write('composer-2-fast\nclaude-sonnet-4-5\ngpt-5.2\n');
  process.exit(0);
}

const st = parseFakeCursorArgs(argv);
if (!st.isPrint) {
  process.stderr.write('fake-cursor: interactive TUI not supported; pass -p/--print\n');
  process.exit(2);
}
if (process.env.FAKE_CURSOR_UNAUTH === '1') {
  process.stderr.write('Not authenticated. Run `agent login` or set CURSOR_API_KEY.\n');
  process.exit(1);
}

const prompt = st.promptArg !== null ? st.promptArg : fs.readFileSync(0, 'utf8');
const sessionId = st.resumeId && st.resumeId !== 'last' ? st.resumeId : 'cursor-sess-888';
const delayMs = Number(process.env.FAKE_CURSOR_DELAY_MS || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.env.FAKE_CURSOR_TOUCH_FILE) {
  fs.writeFileSync(
    path.join(st.workspace, process.env.FAKE_CURSOR_TOUCH_FILE),
    'touched by fake-cursor\n'
  );
}

const summary =
  `Status: DONE\ncursor_model=${st.model} mode=${st.mode} force=${st.force} ` +
  `sandbox=${st.sandbox} trust=${st.trust} workspace=${st.workspace} ` +
  `resumed=${Boolean(st.resumeId)} session=${sessionId}\nprompt_echo=${prompt}`;

const errorEvent = {
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  session_id: sessionId,
  result: 'Simulated cursor failure',
};

if (st.format === 'json') {
  if (delayMs > 0) await sleep(delayMs);
  if (process.env.FAKE_CURSOR_FAIL === '1') {
    process.stdout.write(JSON.stringify(errorEvent) + '\n');
    process.exit(1);
  }
  process.stdout.write(
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 1234,
      duration_api_ms: 1200,
      result: summary,
      session_id: sessionId,
      request_id: 'req-fake-1',
    }) + '\n'
  );
  process.exit(0);
}

if (st.format === 'text') {
  process.stdout.write(summary + '\n');
  process.exit(0);
}

const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
write({
  type: 'system',
  subtype: 'init',
  apiKeySource: 'login',
  cwd: st.workspace,
  session_id: sessionId,
  model: st.model,
  permissionMode: 'default',
});
write({
  type: 'user',
  message: { role: 'user', content: [{ type: 'text', text: prompt }] },
  session_id: sessionId,
});
write({
  type: 'tool_call',
  subtype: 'started',
  call_id: 'call_1',
  tool_call: { readToolCall: { args: { path: 'README.md' } } },
  session_id: sessionId,
});
write({
  type: 'tool_call',
  subtype: 'completed',
  call_id: 'call_1',
  tool_call: {
    readToolCall: {
      args: { path: 'README.md' },
      result: { success: { content: '# temp repo', isEmpty: false } },
    },
  },
  session_id: sessionId,
});

if (delayMs > 0) await sleep(delayMs);

if (process.env.FAKE_CURSOR_FAIL === '1') {
  write(errorEvent);
  process.exit(1);
}

write({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text: summary }] },
  session_id: sessionId,
});
write({
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 2345,
  duration_api_ms: 2300,
  result: summary,
  session_id: sessionId,
  request_id: 'req-fake-1',
});
