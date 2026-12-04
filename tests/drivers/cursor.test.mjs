import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkTargetCliContract } from '../../src/contract-check.mjs';
import { cursorDriver, resolveCursorModelAndEffort } from '../../src/drivers/cursor.mjs';
import { COSPAN_BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

const { cursor: FAKE_CURSOR } = FAKE_FILES;

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-cursor-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# temp repo\n');
  spawnSync('git', ['add', 'README.md'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

function runCospan(args, { cwd, env = {} } = {}) {
  const cfgDir = `${cwd}-cursor-cfg`;
  const r = spawnSync(process.execPath, [COSPAN_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      CURSOR_BIN: FAKE_CURSOR,
      COSPAN_CONFIG_DIR: cfgDir,
      ...env,
    },
  });
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

test('cursor model/effort resolution keeps account default and ignores effort', () => {
  const emptyCfg = { defaults: {}, mappings: {} };
  assert.deepEqual(resolveCursorModelAndEffort({ kind: 'send', config: emptyCfg }), {
    model: null,
    effort: null,
  });
  assert.deepEqual(resolveCursorModelAndEffort({ kind: 'ask', config: emptyCfg }), {
    model: null,
    effort: null,
  });
  assert.deepEqual(
    resolveCursorModelAndEffort({ kind: 'send', model: 'auto', effort: 'high', config: emptyCfg }),
    { model: null, effort: null }
  );
  assert.deepEqual(
    resolveCursorModelAndEffort({
      kind: 'send',
      model: 'inherit',
      effort: 'max',
      config: emptyCfg,
    }),
    { model: null, effort: null }
  );
  assert.deepEqual(
    resolveCursorModelAndEffort({
      kind: 'send',
      model: 'claude-sonnet-4-5',
      effort: 'max',
      config: emptyCfg,
    }),
    { model: 'claude-sonnet-4-5', effort: null }
  );
  const custom = {
    defaults: { cursor: { model: 'inherit' } },
    mappings: { cursor: { fast: 'composer-2-fast' } },
  };
  assert.deepEqual(resolveCursorModelAndEffort({ kind: 'send', model: 'fast', config: custom }), {
    model: 'composer-2-fast',
    effort: null,
  });
});

test('cursor buildInvocation covers 4 permission/readonly quadrants plus resume', () => {
  const base = {
    kind: 'send',
    prompt: 'review auth',
    model: 'claude-sonnet-4-5',
    workspace: '/repo',
  };

  const rw = cursorDriver.buildInvocation({ ...base, readonly: false });
  assert.ok(rw.args.includes('-p'));
  assert.equal(rw.args[rw.args.indexOf('--output-format') + 1], 'stream-json');
  assert.ok(rw.args.includes('--force'));
  assert.ok(!rw.args.includes('--mode'));
  assert.ok(!rw.args.includes('--sandbox'));
  assert.equal(rw.args[rw.args.indexOf('--model') + 1], 'claude-sonnet-4-5');
  assert.equal(rw.stdinText, 'review auth');
  assert.equal(rw.cwd, '/repo');
  assert.equal(rw.args[rw.args.indexOf('--workspace') + 1], '/repo');

  const ro = cursorDriver.buildInvocation({ ...base, readonly: true });
  assert.equal(ro.args[ro.args.indexOf('--mode') + 1], 'ask');
  assert.ok(!ro.args.includes('--force'));

  const rest = cursorDriver.buildInvocation({
    ...base,
    readonly: false,
    permissions: 'restricted',
  });
  assert.ok(rest.args.includes('--force'));
  assert.equal(rest.args[rest.args.indexOf('--sandbox') + 1], 'enabled');

  const roRest = cursorDriver.buildInvocation({
    ...base,
    readonly: true,
    permissions: 'restricted',
  });
  assert.equal(roRest.args[roRest.args.indexOf('--mode') + 1], 'ask');
  assert.equal(roRest.args[roRest.args.indexOf('--sandbox') + 1], 'enabled');
  assert.ok(!roRest.args.includes('--force'));

  const ask = cursorDriver.buildInvocation({ ...base, kind: 'ask' });
  assert.equal(ask.args[ask.args.indexOf('--output-format') + 1], 'json');
  assert.equal(ask.args[ask.args.indexOf('--mode') + 1], 'ask');
  assert.ok(!ask.args.includes('--force'));

  const resumed = cursorDriver.buildInvocation({ ...base, conversationId: 'chat-42' });
  assert.equal(resumed.args[resumed.args.indexOf('--resume') + 1], 'chat-42');
  const askResumed = cursorDriver.buildInvocation({
    ...base,
    kind: 'ask',
    conversationId: 'chat-42',
  });
  assert.ok(!askResumed.args.includes('--resume'));

  const noModel = cursorDriver.buildInvocation({ ...base, model: null });
  assert.ok(!noModel.args.includes('--model'));
  assert.equal(cursorDriver.humanResumeCommand('chat-42'), 'agent --resume chat-42');
  assert.equal(cursorDriver.humanResumeCommand(null), null);
});

test('cursor parseForegroundOutput handles success, errors, and unparseable output', () => {
  const ok = cursorDriver.parseForegroundOutput({
    stdout: JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'answer',
      session_id: 'cur-s1',
      duration_ms: 42,
    }),
    stderr: '',
    exitCode: 0,
  });
  assert.equal(ok.response, 'answer');
  assert.equal(ok.conversationId, 'cur-s1');
  assert.equal(ok.native.target, 'cursor');
  assert.equal(ok.native.duration_ms, 42);

  assert.throws(
    () =>
      cursorDriver.parseForegroundOutput({
        stdout: JSON.stringify({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          result: 'Simulated cursor failure',
        }),
        stderr: '',
        exitCode: 1,
      }),
    /Simulated cursor failure/
  );
  assert.throws(
    () => cursorDriver.parseForegroundOutput({ stdout: 'not json', stderr: '', exitCode: 0 }),
    /did not return parseable JSON/
  );
  assert.throws(
    () =>
      cursorDriver.parseForegroundOutput({
        stdout: '',
        stderr: 'Not authenticated',
        exitCode: 1,
      }),
    /did not return parseable JSON/
  );
});

test('cursor stream session projects text, tool calls, and terminal result', () => {
  let seenSession = null;
  const session = cursorDriver.createStreamSession({
    onConversation: (id) => {
      seenSession = id;
    },
  });

  session.acceptEvent({ type: 'system', subtype: 'init', session_id: 'cur-s1' });
  assert.equal(seenSession, 'cur-s1');

  session.acceptEvent({
    type: 'assistant',
    session_id: 'cur-s1',
    message: { content: [{ type: 'text', text: 'Part 1 ' }] },
  });
  session.acceptEvent({
    type: 'assistant',
    session_id: 'cur-s1',
    message: { content: [{ type: 'text', text: 'Part 2' }] },
  });
  assert.match(session.snapshot().latest_text.text, /Part 1 Part 2/);

  session.acceptEvent({
    type: 'tool_call',
    subtype: 'started',
    call_id: 'call_1',
    tool_call: { writeToolCall: { args: { path: 'src/app.mjs' } } },
    session_id: 'cur-s1',
  });
  assert.equal(session.snapshot().phase, 'editing');
  assert.deepEqual(session.snapshot().touched_files, ['src/app.mjs']);

  session.acceptEvent({
    type: 'tool_call',
    subtype: 'completed',
    call_id: 'call_1',
    tool_call: {
      writeToolCall: {
        args: { path: 'src/app.mjs' },
        result: { success: { content: 'updated' } },
      },
    },
    session_id: 'cur-s1',
  });
  const terminal = session.acceptEvent({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: 'cur-s1',
    result: 'Final answer',
    duration_ms: 99,
  });
  assert.equal(terminal, true);

  const fin = session.finalize(0);
  assert.equal(fin.streamFailure, null);
  assert.equal(fin.payload.response, 'Final answer');
  assert.equal(fin.payload.conversation_id, 'cur-s1');
  assert.equal(fin.native.subtype, 'success');
  assert.equal(fin.native.duration_ms, 99);
});

test('cursor stream session surfaces error events and non-zero exits', () => {
  const errSession = cursorDriver.createStreamSession();
  errSession.acceptEvent({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    result: 'Simulated cursor stream failure',
  });
  assert.match(errSession.finalize(0).streamFailure, /Simulated cursor stream failure/);

  const crashSession = cursorDriver.createStreamSession();
  crashSession.writeStderr('Not authenticated. Run `agent login`.');
  const crashed = crashSession.finalize(1);
  assert.match(crashed.streamFailure, /Not authenticated/);
  assert.equal(crashed.payload, null);
});

test('cursor zero-token CLI contract checker validates the fake harness', () => {
  const res = checkTargetCliContract('cursor', FAKE_CURSOR);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.verified_flags >= 10);
});

test('cursor end-to-end ask and detached send/wait through fake CLI', () => {
  const repo = makeTempGitRepo();
  try {
    const ask = runCospan(['ask', '--to', 'cursor', '--prompt', 'hello cursor'], { cwd: repo });
    assert.equal(ask.code, 0, `ask stderr=${ask.stderr}\nstdout=${ask.stdout}`);
    assert.match(ask.stdout, /cursor_model=inherit/);
    assert.match(ask.stdout, /mode=ask force=false/);
    assert.match(ask.stdout, /hello cursor/);

    const send = runCospan(
      ['send', '--to', 'cursor', '--prompt', 'do work', '--wait', '--timeout', '30s'],
      { cwd: repo }
    );
    assert.equal(send.code, 0, `send stderr=${send.stderr}\nstdout=${send.stdout}`);
    assert.match(send.stderr, /\[cospan\] job cursor-/);
    assert.match(send.stdout, /status=done/);
    assert.match(send.stdout, /do work/);
  } finally {
    rmTree(repo);
    rmTree(`${repo}-cursor-cfg`);
  }
});
