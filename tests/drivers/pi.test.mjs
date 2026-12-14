import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkTargetCliContract } from '../../src/runtime/drivers/contract-check.mjs';
import { piDriver, resolvePiModelAndEffort } from '../../src/runtime/drivers/pi.mjs';
import { BUILTIN_CONFIG } from '../../src/runtime/targets/config.mjs';
import { COSPAN_BIN as BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

const { pi: FAKE_PI } = FAKE_FILES;

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pi-'));
  const gitOpts = { cwd: dir, windowsHide: true };
  spawnSync('git', ['init', '-q'], gitOpts);
  spawnSync('git', ['config', 'user.email', 'test@example.com'], gitOpts);
  spawnSync('git', ['config', 'user.name', 'Test'], gitOpts);
  fs.writeFileSync(path.join(dir, 'README.md'), '# temp repo\n');
  spawnSync('git', ['add', 'README.md'], gitOpts);
  spawnSync('git', ['commit', '-q', '-m', 'init'], gitOpts);
  return dir;
}

function runCospan(args, { cwd, env = {} } = {}) {
  const cfgDir = cwd + '-cospan-cfg';
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      PI_BIN: FAKE_PI,
      COSPAN_HOME: cfgDir,
      COSPAN_CONFIG_DIR: cfgDir,
      COSPAN_NO_UPDATE_CHECK: '1',
      ...env,
    },
  });
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function streamEvents(session, events) {
  for (const event of events) session.acceptEvent(event);
}

const assistantEnd = (stopReason, text = '', extra = {}) => ({
  type: 'message_end',
  message: {
    role: 'assistant',
    stopReason,
    content: text ? [{ type: 'text', text }] : [],
    usage: { input: 3, output: 2 },
    ...extra,
  },
});

test('pi model/effort resolution inherits by default and maps none/ultra explicitly', () => {
  const cfg = BUILTIN_CONFIG;
  assert.deepEqual(resolvePiModelAndEffort({ kind: 'send', config: cfg }), {
    model: null,
    effort: null,
  });
  assert.deepEqual(resolvePiModelAndEffort({ kind: 'ask', config: cfg }), {
    model: null,
    effort: null,
  });
  assert.deepEqual(
    resolvePiModelAndEffort({ kind: 'send', model: 'openai/gpt-x', effort: 'xhigh', config: cfg }),
    { model: 'openai/gpt-x', effort: 'xhigh' }
  );
  assert.equal(resolvePiModelAndEffort({ effort: 'none', config: cfg }).effort, 'off');
  assert.equal(resolvePiModelAndEffort({ effort: 'off', config: cfg }).effort, 'off');
  assert.equal(resolvePiModelAndEffort({ effort: 'ultra', config: cfg }).effort, 'max');
  assert.throws(
    () => resolvePiModelAndEffort({ effort: 'bogus', config: cfg }),
    /invalid --effort/
  );
});

test('pi invocation uses stdin, space-separated flags only, and gates access', () => {
  const flag = (inv, name) => inv.args[inv.args.indexOf(name) + 1];
  const send = piDriver.buildInvocation({
    kind: 'send',
    prompt: '@file and -dash',
    model: 'anthropic/claude-x',
    effort: 'high',
    workspace: '/repo',
  });
  assert.equal(send.stdinText, '@file and -dash');
  assert.equal(send.cwd, '/repo');
  assert.ok(send.args.every((arg) => !arg.includes('=')));
  assert.ok(send.args.includes('--no-mcp') && send.args.includes('--no-approve'));
  assert.ok(!send.args.includes('--tools') && !send.args.includes('--session-id'));
  assert.equal(flag(send, '--mode'), 'json');
  assert.equal(flag(send, '--model'), 'anthropic/claude-x');
  assert.equal(flag(send, '--thinking'), 'high');

  const readonly = piDriver.buildInvocation({
    kind: 'send',
    prompt: 'audit',
    workspace: '/repo',
    readonly: true,
    permissions: 'restricted',
    conversationId: 'pi-sess-1',
  });
  assert.equal(flag(readonly, '--tools'), 'read,grep,find,ls');
  assert.equal(flag(readonly, '--session-id'), 'pi-sess-1');

  const ask = piDriver.buildInvocation({ kind: 'ask', prompt: 'ping', workspace: '/repo' });
  assert.equal(flag(ask, '--tools'), 'read,grep,find,ls');
  assert.ok(ask.args.includes('--no-session') && !ask.args.includes('--session-id'));

  assert.throws(
    () =>
      piDriver.buildInvocation({
        kind: 'send',
        prompt: 'x',
        workspace: '/r',
        permissions: 'restricted',
      }),
    /--restricted is only supported together with --readonly/
  );
  assert.throws(
    () => piDriver.buildInvocation({ prompt: 'x', workspace: '/r', model: '--tools' }),
    /invalid --model/
  );
  assert.throws(
    () => piDriver.buildInvocation({ prompt: 'x', workspace: '/r', conversationId: '../x' }),
    /invalid pi session id/
  );
});

test('pi stream session reports done only for a final stop message after agent_settled', () => {
  let seenId = null;
  const session = piDriver.createStreamSession({ onConversation: (id) => (seenId = id) });
  streamEvents(session, [
    { type: 'session', version: 3, id: 'pi-s1', cwd: '/repo' },
    { type: 'agent_start' },
    { type: 'entry_appended', entry: {} },
    { type: 'tool_execution_start', toolCallId: 't1', toolName: 'edit', args: { path: 'a.mjs' } },
    { type: 'tool_execution_end', toolCallId: 't1', toolName: 'edit', result: {}, isError: false },
    { type: 'tool_execution_start', toolCallId: 't2', toolName: 'bash', args: { command: 'x' } },
    { type: 'tool_execution_end', toolCallId: 't2', toolName: 'bash', result: {}, isError: true },
    assistantEnd('toolUse', 'calling tools'),
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello ' },
    },
    assistantEnd('stop', 'Hello Pi'),
    { type: 'agent_end', messages: [], willRetry: false },
  ]);
  assert.equal(session.finalize(0).payload, null, 'not done before agent_settled');
  assert.equal(session.acceptEvent({ type: 'agent_settled', aborted: false }), true);
  const fin = session.finalize(0);
  assert.equal(seenId, 'pi-s1');
  assert.equal(fin.payload.response, 'Hello Pi');
  assert.equal(fin.payload.conversation_id, 'pi-s1');
  assert.deepEqual(fin.payload.usage, { input: 3, output: 2 });
  const snap = session.snapshot();
  assert.deepEqual(snap.touched_files, ['a.mjs']);
  assert.deepEqual(
    snap.recent_activities.map((a) => [a.tool, a.status]),
    [
      ['edit', 'done'],
      ['bash', 'error'],
    ]
  );
});

test('pi stream session fails on exit-0 provider errors, truncation, and aborts', () => {
  const cases = [
    [
      [assistantEnd('error', '', { errorMessage: '401: bad key' })],
      { aborted: false },
      /401: bad key/,
    ],
    [[assistantEnd('length', 'cut')], { aborted: false }, /stopReason=length/],
    [[assistantEnd('toolUse', 'working')], { aborted: false }, /stopReason=toolUse/],
    [[assistantEnd('aborted', 'x')], { aborted: false }, /aborted/],
    [[assistantEnd('stop', 'fine')], { aborted: true }, /aborted/],
    [[], { aborted: false }, /no assistant message/],
    [
      [
        assistantEnd('error', ''),
        { type: 'auto_retry_end', success: false, attempt: 3, finalError: '529 overloaded' },
      ],
      { aborted: false },
      /529 overloaded/,
    ],
  ];
  for (const [events, settled, re] of cases) {
    const session = piDriver.createStreamSession();
    streamEvents(session, events);
    session.acceptEvent({ type: 'agent_settled', ...settled });
    const fin = session.finalize(0);
    assert.equal(fin.payload, null, String(re));
    assert.match(fin.streamFailure, re);
  }

  const crash = piDriver.createStreamSession();
  crash.writeStderr('Error: Unknown option: --model');
  const fin = crash.finalize(1);
  assert.equal(fin.payload, null);
  assert.match(fin.streamFailure, /code 1: Error: Unknown option/);

  const silent = piDriver.createStreamSession();
  silent.acceptEvent({ type: 'session', id: 'only-header' });
  const silentFin = silent.finalize(0);
  assert.equal(silentFin.payload, null);
  assert.equal(silentFin.reason, 'missing_result');
});

test('pi foreground output replays the JSONL stream', () => {
  const stdout =
    [
      { type: 'session', id: 'pi-ask-1' },
      assistantEnd('stop', 'pong'),
      { type: 'agent_settled', aborted: false },
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n';
  const out = piDriver.parseForegroundOutput({ stdout, stderr: '', exitCode: 0 });
  assert.equal(out.response, 'pong');
  assert.equal(out.conversationId, 'pi-ask-1');
  const errStdout =
    [assistantEnd('error', '', { errorMessage: 'boom' }), { type: 'agent_settled', aborted: false }]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n';
  assert.throws(
    () => piDriver.parseForegroundOutput({ stdout: errStdout, stderr: '', exitCode: 0 }),
    /boom/
  );
});

test('pi CLI contract check verifies the flags the driver depends on', () => {
  const ok = checkTargetCliContract('pi', FAKE_PI);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.verified_flags, 9);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pi-contract-'));
  try {
    const drifted = path.join(tmpDir, 'drifted-pi.mjs');
    fs.writeFileSync(drifted, "process.stdout.write('--print --mode --model\\n');\n");
    const res = checkTargetCliContract('pi', drifted);
    assert.equal(res.ok, false);
    assert.ok(res.missing_flags.some((f) => f.includes('--no-mcp')));
    assert.ok(res.missing_flags.some((f) => f.includes('--tools')));
  } finally {
    rmTree(tmpDir);
  }
});

test('pi offline runtime: ask, send->wait->continue, read-only, and errors', () => {
  const repo = makeTempGitRepo();
  try {
    const ask = runCospan(['ask', '--to', 'pi', '--prompt', 'hello'], { cwd: repo });
    assert.equal(ask.code, 0, ask.stderr);
    assert.match(ask.stdout, /pi_model=inherit thinking=inherit tools=read,grep,find,ls mcp=false/);
    assert.match(ask.stdout, /approve=off session_mode=none/);
    assert.match(ask.stdout, /prompt_echo=[\s\S]*hello/);

    const askModel = runCospan(
      ['ask', '--to', 'pi', '--model', 'acme/m1', '--effort', 'none', '--prompt', 'hi'],
      { cwd: repo }
    );
    assert.match(askModel.stdout, /pi_model=acme\/m1 thinking=off/);

    const askFail = runCospan(['ask', '--to', 'pi', '--prompt', 'x'], {
      cwd: repo,
      env: { FAKE_PI_SCENARIO: 'provider_error' },
    });
    assert.equal(askFail.code, 1);
    assert.match(askFail.stderr, /401: \{"message":"mock invalid api key"\}/);

    const askUnauth = runCospan(['ask', '--to', 'pi', '--prompt', 'x'], {
      cwd: repo,
      env: { FAKE_PI_UNAUTH: '1' },
    });
    assert.equal(askUnauth.code, 1);
    assert.match(askUnauth.stderr, /No API key found/);

    const ro = runCospan(['send', '--to', 'pi', '--readonly', '--json', '--prompt', 'Inspect'], {
      cwd: repo,
      env: { FAKE_PI_TOUCH_FILE: 'note.txt' },
    });
    assert.equal(ro.code, 0, ro.stderr);
    const roId = JSON.parse(ro.stdout).job_id;
    const roWait = runCospan(['wait', roId, '--timeout', '10s'], { cwd: repo });
    assert.equal(roWait.code, 0, roWait.stderr);
    assert.match(roWait.stdout, /status=done/);
    assert.match(roWait.stdout, /tools=read,grep,find,ls/);
    assert.equal(fs.existsSync(path.join(repo, 'note.txt')), false);

    const rw = runCospan(['send', '--to', 'pi', '--json', '--prompt', 'Write it'], {
      cwd: repo,
      env: { FAKE_PI_TOUCH_FILE: 'note.txt' },
    });
    const rwId = JSON.parse(rw.stdout).job_id;
    const rwWait = runCospan(['wait', rwId, '--timeout', '10s'], { cwd: repo });
    assert.equal(rwWait.code, 0, rwWait.stderr);
    assert.match(rwWait.stdout, /tools=default/);
    assert.match(rwWait.stdout, /note\.txt/);
    assert.equal(fs.existsSync(path.join(repo, 'note.txt')), true);

    const cont = runCospan(
      ['continue', '--last', '--to', 'pi', '--effort', 'low', '--json', '--prompt', 'Follow-up'],
      { cwd: repo }
    );
    assert.equal(cont.code, 0, cont.stderr);
    const contInfo = JSON.parse(cont.stdout);
    assert.equal(contInfo.conversation_id, 'pi-sess-999');
    const contWait = runCospan(['wait', contInfo.job_id, '--timeout', '10s'], { cwd: repo });
    assert.equal(contWait.code, 0, contWait.stderr);
    assert.match(contWait.stdout, /thinking=low/);
    assert.match(contWait.stdout, /resumed=true session=pi-sess-999/);
    assert.match(contWait.stdout, /interactive_resume: pi --session-id pi-sess-999/);

    for (const [env, re] of [
      [{ FAKE_PI_SCENARIO: 'provider_error' }, /401: \{"message":"mock invalid api key"\}/],
      [{ FAKE_PI_SCENARIO: 'length' }, /stopReason=length/],
      [{ FAKE_PI_SCENARIO: 'aborted' }, /abort/i],
      [{ FAKE_PI_SCENARIO: 'no_settle' }, /did not|no result|without/i],
    ]) {
      const s = runCospan(['send', '--to', 'pi', '--json', '--prompt', 'Fail'], { cwd: repo, env });
      assert.equal(s.code, 0, s.stderr);
      const w = runCospan(['wait', JSON.parse(s.stdout).job_id, '--timeout', '10s'], { cwd: repo });
      assert.equal(w.code, 3, w.stdout);
      assert.doesNotMatch(w.stdout, /status=done/);
      assert.match(w.stdout, re);
    }

    const restricted = runCospan(
      ['send', '--to', 'pi', '--restricted', '--json', '--prompt', 'Sandbox please'],
      { cwd: repo }
    );
    const rId = JSON.parse(restricted.stdout).job_id;
    const rWait = runCospan(['wait', rId, '--timeout', '10s'], { cwd: repo });
    assert.equal(rWait.code, 3, rWait.stdout);
    assert.match(rWait.stdout, /--restricted is only supported together with --readonly/);
  } finally {
    rmTree(repo);
    rmTree(repo + '-cospan-cfg');
  }
});
