import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { kiroAdapter, resolveKiroModelAndEffort } from '../../src/runtime/harnesses/kiro.mjs';
import { listWorkspaceBoard, readBoardJobDetail } from '../../src/hosts/sidebar/state.mjs';
import { BUILTIN_CONFIG, TARGET_MODEL_SHORTCUTS } from '../../src/runtime/targets/config.mjs';
import { checkTargetCliContract } from '../../src/runtime/targets/contract-check.mjs';
import { resolveTarget } from '../../src/runtime/targets/registry.mjs';
import { COSPAN_BIN as BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { buildChildEnv, makeTempGitRepo, rmTree } from '../helpers/windows.mjs';

const { kiro: FAKE_KIRO } = FAKE_FILES;

function runCospan(args, { cwd, env = {}, input } = {}) {
  const cfgDir = `${cwd}-cospan-cfg`;
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    windowsHide: true,
    env: buildChildEnv({
      KIRO_BIN: FAKE_KIRO,
      COSPAN_HOME: cfgDir,
      COSPAN_CONFIG_DIR: cfgDir,
      COSPAN_NO_UPDATE_CHECK: '1',
      ...env,
    }),
  });
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

test('kiro defaults to inherit, has no model aliases, and rejects option injection', () => {
  assert.deepEqual(TARGET_MODEL_SHORTCUTS.kiro, []);
  assert.deepEqual(BUILTIN_CONFIG.mappings.kiro, {});
  assert.deepEqual(resolveKiroModelAndEffort({ kind: 'send', config: BUILTIN_CONFIG }), {
    model: null,
    effort: null,
  });
  assert.deepEqual(resolveKiroModelAndEffort({ kind: 'ask', config: BUILTIN_CONFIG }), {
    model: null,
    effort: null,
  });
  assert.deepEqual(
    resolveKiroModelAndEffort({
      kind: 'send',
      model: 'claude-sonnet-4.5',
      effort: 'xhigh',
      config: BUILTIN_CONFIG,
    }),
    { model: 'claude-sonnet-4.5', effort: 'xhigh' }
  );
  const customCfg = {
    defaults: { kiro: { effort: 'high' } },
    mappings: { kiro: { team: 'custom-team-model' } },
  };
  assert.deepEqual(resolveKiroModelAndEffort({ kind: 'send', model: 'team', config: customCfg }), {
    model: 'custom-team-model',
    effort: 'high',
  });
  for (const bad of ['bogus', '--trust-all-tools', 'minimal']) {
    assert.throws(() => resolveKiroModelAndEffort({ effort: bad, config: BUILTIN_CONFIG }));
  }
  for (const bad of ['--trust-all-tools', '-a', ' --agent', 'm\n--evil', '   ']) {
    assert.throws(
      () => resolveKiroModelAndEffort({ model: bad, config: BUILTIN_CONFIG }),
      /invalid --model/
    );
  }
});

test('kiro 4-quadrant permissions avoid blanket trust and guard resume/model IDs', () => {
  const flag = (inv, name) => inv.args[inv.args.indexOf(name) + 1];

  // Unrestricted writable: respects native Kiro permissions (no --trust-all-tools, no --sandbox).
  const rwUnres = kiroAdapter.buildInvocation({
    kind: 'send',
    prompt: '--not-a-flag prompt',
    model: 'explicit-model-id',
    effort: 'max',
    workspace: '/repo',
  });
  assert.deepEqual(rwUnres.args.slice(0, 5), [
    'chat',
    '--v3',
    '--no-interactive',
    '--output-format',
    'stream-json',
  ]);
  assert.equal(rwUnres.args.includes('--trust-all-tools'), false);
  assert.equal(rwUnres.args.includes('--sandbox'), false);
  assert.equal(rwUnres.args.includes('--workspace-trust=untrusted'), false);
  assert.equal(flag(rwUnres, '--model'), 'explicit-model-id');
  assert.equal(flag(rwUnres, '--effort'), 'max');
  assert.equal(rwUnres.stdinText, '--not-a-flag prompt');

  // Unrestricted readonly/ask: --workspace-trust=untrusted + narrow --trust-tools.
  const roUnres = kiroAdapter.buildInvocation({
    kind: 'send',
    prompt: 'audit',
    workspace: '/repo',
    readonly: true,
    conversationId: 'sess_kiro-42',
  });
  assert.ok(roUnres.args.includes('--workspace-trust=untrusted'));
  assert.ok(roUnres.args.includes('--trust-tools=read_file,grep_search'));
  assert.equal(roUnres.args.includes('--trust-all-tools'), false);
  assert.equal(roUnres.args.includes('--sandbox'), false);
  assert.equal(flag(roUnres, '--resume-id'), 'sess_kiro-42');

  const askUnres = kiroAdapter.buildInvocation({
    kind: 'ask',
    prompt: 'quick',
    workspace: '/repo',
    conversationId: 'ignored_on_ask',
  });
  assert.ok(askUnres.args.includes('--workspace-trust=untrusted'));
  assert.ok(askUnres.args.includes('--trust-tools=read_file,grep_search'));
  assert.equal(askUnres.args.includes('--resume-id'), false);
  assert.equal(askUnres.args.includes('--trust-all-tools'), false);

  // Restricted writable & readonly: pass --sandbox, never --trust-all-tools.
  const rwRes = kiroAdapter.buildInvocation({
    kind: 'send',
    prompt: 'edit',
    workspace: '/repo',
    permissions: 'restricted',
  });
  assert.ok(rwRes.args.includes('--sandbox'));
  assert.equal(rwRes.args.includes('--trust-all-tools'), false);
  assert.equal(rwRes.args.includes('--workspace-trust=untrusted'), false);

  const roRes = kiroAdapter.buildInvocation({
    kind: 'send',
    prompt: 'audit',
    workspace: '/repo',
    readonly: true,
    permissions: 'restricted',
  });
  assert.ok(roRes.args.includes('--sandbox'));
  assert.ok(roRes.args.includes('--workspace-trust=untrusted'));
  assert.ok(roRes.args.includes('--trust-tools=read_file,grep_search'));
  assert.equal(roRes.args.includes('--trust-all-tools'), false);

  // Unsafe session IDs, model, and effort are rejected.
  for (const badId of ['--trust-all-tools', '-a', '../etc', 'a/b', 'id;rm', 'id space', '']) {
    assert.throws(
      () => kiroAdapter.buildInvocation({ prompt: 'x', workspace: '/repo', conversationId: badId }),
      /invalid --resume-id/
    );
    assert.equal(kiroAdapter.humanResumeCommand(badId), null);
  }
  assert.equal(kiroAdapter.humanResumeCommand('sess_ok-1'), 'kiro-cli chat --resume-id sess_ok-1');
  assert.throws(
    () => kiroAdapter.buildInvocation({ prompt: 'x', workspace: '/repo', model: '--bad' }),
    /invalid --model/
  );
  assert.throws(
    () => kiroAdapter.buildInvocation({ prompt: 'x', workspace: '/repo', effort: '--bad' }),
    /invalid --effort/
  );
});

test('kiro stream enforces runFinished, truncation recovery, tools, and negative cases', () => {
  const sid = 'sess_f17ab0a';
  const msg = (text) => ({
    type: 'sessionUpdate',
    data: {
      sessionId: sid,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  });
  const fin = (attrs = {}) => ({
    type: 'runFinished',
    data: {
      sessionId: sid,
      status: 'success',
      stopReason: 'end_turn',
      finalText: 'Final answer',
      finalTextTruncated: false,
      ...attrs,
    },
  });

  // Full session: runStarted, thought (ignored), tools, narration, unrecognized event, runFinished.
  let seenId = null;
  const s = kiroAdapter.createStreamSession({ onConversation: (id) => (seenId = id) });
  s.acceptEvent({ type: 'runStarted', data: { sessionId: sid } });
  s.acceptEvent({ type: 'unknownFutureEvent', data: { sessionId: '../unsafe' } });
  s.acceptEvent({
    type: 'sessionUpdate',
    data: {
      sessionId: sid,
      update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Secret' } },
    },
  });
  s.acceptEvent({
    type: 'sessionUpdate',
    data: {
      sessionId: sid,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-1',
        toolName: 'fs_write',
        kind: 'edit',
        status: 'in_progress',
        rawInput: { path: 'src/a.mjs' },
      },
    },
  });
  s.acceptEvent({
    type: 'sessionUpdate',
    data: {
      sessionId: sid,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        status: 'completed',
        rawOutput: 'ok',
        locations: [{ path: 'src/b.mjs' }],
      },
    },
  });
  s.acceptEvent(msg('Working...'));
  s.acceptEvent(fin());
  const ok = s.finalize(0);
  assert.equal(seenId, sid);
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.response, 'Final answer');
  assert.equal(ok.native.stop_reason, 'end_turn');
  assert.deepEqual(s.snapshot().touched_files, ['src/a.mjs', 'src/b.mjs']);

  // finalTextTruncated=true recovers from complete chunks; fails when no chunks exist.
  const trunc = kiroAdapter.createStreamSession();
  trunc.acceptEvent(msg('Part 1 '));
  trunc.acceptEvent(msg('Part 2'));
  trunc.acceptEvent(fin({ finalText: 'Part', finalTextTruncated: true }));
  assert.equal(trunc.finalize(0).payload.response, 'Part 1 Part 2');
});

test('kiro stream rejects truncated-without-chunks, empty, denied, error, and crash cases', () => {
  const sid = 'sess_f17ab0a';
  const msg = (text) => ({
    type: 'sessionUpdate',
    data: {
      sessionId: sid,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  });
  const fin = (attrs = {}) => ({
    type: 'runFinished',
    data: {
      sessionId: sid,
      status: 'success',
      stopReason: 'end_turn',
      finalText: 'Final answer',
      finalTextTruncated: false,
      ...attrs,
    },
  });

  const runEvents = (events, exitCode = 0) => {
    const sess = kiroAdapter.createStreamSession();
    for (const ev of events) sess.acceptEvent(ev);
    return sess.finalize(exitCode);
  };

  for (const [label, events, exitCode, reason, re] of [
    [
      'truncated without chunks',
      [fin({ finalTextTruncated: true })],
      0,
      'target_error',
      /truncated/,
    ],
    ['empty finalText', [fin({ finalText: '  ' })], 0, 'target_error', /non-empty finalText/],
    [
      'malformed runFinished',
      [{ type: 'runFinished', data: null }],
      0,
      'target_error',
      /malformed/,
    ],
    ['missing stopReason', [fin({ stopReason: undefined })], 0, 'target_error', /stopReason/],
    ['status error', [msg('x'), fin({ status: 'error' })], 0, 'target_error', /status "error"/],
    ['refusal stop', [msg('x'), fin({ stopReason: 'refusal' })], 0, 'target_error', /refusal/],
    [
      'cancelled stop',
      [msg('x'), fin({ stopReason: 'cancelled' })],
      0,
      'target_error',
      /cancelled/,
    ],
    ['missing terminal event', [msg('partial')], 0, 'missing_result', null],
    [
      'late runError',
      [msg('ok'), fin(), { type: 'runError', data: { message: 'Not logged in' } }],
      0,
      'target_error',
      /Not logged in/,
    ],
    [
      'runInterrupted',
      [msg('ok'), { type: 'runInterrupted', data: { message: 'Interrupted' } }],
      0,
      'target_error',
      /Interrupted/,
    ],
    ['nonzero exit after done', [msg('ok'), fin()], 1, 'target_error', /code 1/],
  ]) {
    const res = runEvents(events, exitCode);
    assert.equal(res.ok, false, label);
    assert.equal(res.payload, null, label);
    assert.equal(res.reason, reason, label);
    if (re) assert.match(res.streamFailure || '', re, label);
  }
});

test('kiro truncated recovery rejects malformed/dropped chunks and contradictory prefix', () => {
  const sid = 'sess_f17ab0a';
  const msg = (text) => ({
    type: 'sessionUpdate',
    data: {
      sessionId: sid,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  });
  const fin = (attrs = {}) => ({
    type: 'runFinished',
    data: {
      sessionId: sid,
      status: 'success',
      stopReason: 'end_turn',
      finalText: 'Part',
      finalTextTruncated: true,
      ...attrs,
    },
  });
  const malformedChunk = {
    type: 'sessionUpdate',
    data: {
      sessionId: sid,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 99 } },
    },
  };

  for (const [label, events] of [
    ['contradictory prefix', [msg('Different reply'), fin()]],
    ['equal length not strictly longer', [msg('Part'), fin()]],
    ['empty finalText prefix', [msg('Part 1'), fin({ finalText: ' ' })]],
    ['malformed agent_message_chunk', [msg('Part'), malformedChunk, msg(' 2'), fin()]],
  ]) {
    const sess = kiroAdapter.createStreamSession();
    for (const ev of events) sess.acceptEvent(ev);
    const res = sess.finalize(0);
    assert.equal(res.ok, false, label);
    assert.match(res.streamFailure || '', /truncated/, label);
  }

  // Stream parser warning (dropped record) blocks truncated recovery in stream and foreground.
  const warnSess = kiroAdapter.createStreamSession();
  warnSess.acceptEvent(msg('Part'));
  warnSess.warn('Malformed record retained in raw output.');
  warnSess.acceptEvent(msg(' 2'));
  warnSess.acceptEvent(fin());
  assert.equal(warnSess.finalize(0).ok, false);

  const line = (obj) => JSON.stringify(obj) + '\n';
  for (const stdout of [
    line(msg('Part')) + '{malformed json\n' + line(msg(' 2')) + line(fin()),
    line(msg('Part')) + line(malformedChunk) + line(msg(' 2')) + line(fin()),
    line(msg('Other text')) + line(fin()),
    line(fin()),
  ]) {
    assert.throws(
      () => kiroAdapter.parseForegroundOutput({ stdout, stderr: '', exitCode: 0 }),
      /truncated/
    );
  }
});

test('kiro chat --help contract (without hidden --sandbox) and Windows/POSIX discovery', (t) => {
  const okRes = checkTargetCliContract('kiro', FAKE_KIRO);
  assert.equal(okRes.ok, true, JSON.stringify(okRes));
  assert.equal(okRes.probes_checked, 1);
  assert.equal(okRes.verified_flags, 8);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-kiro-disc-'));
  t.after(() => rmTree(tmp));
  const drifted = path.join(tmp, 'drifted.mjs');
  fs.writeFileSync(drifted, '#!/usr/bin/env node\nprocess.stdout.write("--v3 --model\\n");\n');
  const driftRes = checkTargetCliContract('kiro', drifted);
  assert.equal(driftRes.ok, false);
  assert.ok(driftRes.missing_flags.some((f) => f.includes('--workspace-trust')));
  assert.equal(
    driftRes.missing_flags.some((f) => f.includes('--sandbox')),
    false
  );

  const writeBin = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '#!/bin/sh\necho fake\n', { mode: 0o755 });
    return file;
  };
  const winHome = path.join(tmp, 'win-home');
  const appData = path.join(winHome, 'AppData', 'Roaming');
  const localAppData = path.join(winHome, 'AppData', 'Local');
  const kiroExe = writeBin(path.join(localAppData, 'Kiro-Cli', 'kiro-cli.exe'));
  const npmCmd = writeBin(path.join(appData, 'npm', 'kiro-cli.cmd'));
  const localBin = writeBin(path.join(winHome, '.local', 'bin', 'kiro-cli.exe'));
  const prevHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = path.join(tmp, 'cospan-home');
  try {
    const winEnv = { USERPROFILE: winHome, APPDATA: appData, LOCALAPPDATA: localAppData, PATH: '' };
    assert.deepEqual(resolveTarget('kiro', { env: winEnv, platform: 'win32' }), {
      binary: kiroExe,
      selection: 'fallback',
    });
    fs.unlinkSync(kiroExe);
    assert.deepEqual(resolveTarget('kiro', { env: winEnv, platform: 'win32' }), {
      binary: npmCmd,
      selection: 'fallback',
    });
    fs.unlinkSync(npmCmd);
    assert.deepEqual(resolveTarget('kiro', { env: winEnv, platform: 'win32' }), {
      binary: localBin,
      selection: 'fallback',
    });
    if (process.platform !== 'win32') {
      const posixHome = path.join(tmp, 'posix-home');
      const posixBin = writeBin(path.join(posixHome, '.local', 'bin', 'kiro-cli'));
      assert.deepEqual(
        resolveTarget('kiro', { env: { HOME: posixHome, PATH: '' }, platform: 'darwin' }),
        { binary: posixBin, selection: 'fallback' }
      );
      assert.deepEqual(
        resolveTarget('kiro', {
          env: { HOME: posixHome, PATH: '', KIRO_BIN: '/override/kiro-cli' },
          platform: 'darwin',
        }),
        { binary: '/override/kiro-cli', selection: 'env' }
      );
    }
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
  }
});

test('kiro offline CLI covers ask, send/observe/continue, permissions, and failures', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-kiro-rt-'));
  const repo = makeTempGitRepo(root);
  t.after(() => {
    rmTree(root);
    rmTree(`${repo}-cospan-cfg`);
  });

  const ask = runCospan(['ask', '--to', 'kiro', '--prompt', 'hello kiro'], { cwd: repo });
  assert.equal(ask.code, 0, ask.stderr);
  assert.match(
    ask.stdout,
    /kiro_model=inherit effort=inherit sandbox=false trust_all=false trust_tools=read_file,grep_search workspace_trust=untrusted/
  );

  const askRes = runCospan(
    [
      'ask',
      '--to',
      'kiro',
      '--restricted',
      '--model',
      'my-model',
      '--effort',
      'high',
      '--prompt',
      'hi',
    ],
    { cwd: repo }
  );
  assert.equal(askRes.code, 0, askRes.stderr);
  assert.match(askRes.stdout, /kiro_model=my-model effort=high sandbox=true trust_all=false/);

  const badModel = runCospan(['ask', '--to', 'kiro', '--model', '--sandbox', '--prompt', 'x'], {
    cwd: repo,
  });
  assert.equal(badModel.code, 1);
  assert.match(badModel.stderr, /invalid --model/);

  // Readonly send + observe + continue.
  const sendRo = runCospan(
    ['send', '--to', 'kiro', '--readonly', '--json', '--prompt', 'Inspect'],
    { cwd: repo, env: { FAKE_KIRO_TOUCH_FILE: 'kiro-note.txt' } }
  );
  assert.equal(sendRo.code, 0, sendRo.stderr);
  const { job_id: job1 } = JSON.parse(sendRo.stdout);
  const wait1 = runCospan(['wait', job1, '--timeout', '10s'], { cwd: repo });
  assert.equal(wait1.code, 0, wait1.stderr);
  assert.match(wait1.stdout, /trust_all=false.*workspace_trust=untrusted/);
  assert.match(wait1.stdout, /\[cospan warning\] Job ran with --readonly/);
  const obs1 = JSON.parse(runCospan(['observe', job1], { cwd: repo }).stdout);
  assert.equal(obs1.native.stop_reason, 'end_turn');
  // Verify kiro job renders cleanly in sidebar board & detail metadata.
  const prevHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = `${repo}-cospan-cfg`;
  try {
    const board = listWorkspaceBoard(repo);
    assert.equal(board.jobs[0].id, job1);
    assert.equal(board.jobs[0].target, 'kiro');
    const detail = readBoardJobDetail(repo, job1);
    assert.equal(detail.ok, true);
    assert.equal(detail.job.target, 'kiro');
    assert.equal(detail.job.conversation_id, 'sess_kiro_314');
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
  }

  const cont = runCospan(
    ['continue', '--last', '--to', 'kiro', '--effort', 'low', '--wait', '--prompt', 'Follow-up'],
    { cwd: repo }
  );
  assert.equal(cont.code, 0, cont.stderr);
  assert.match(cont.stdout, /effort=low.*resumed=true session=sess_kiro_314/);
  assert.match(cont.stdout, /interactive_resume: kiro-cli chat --resume-id sess_kiro_314/);

  // Restricted writable send passes --sandbox without --trust-all-tools.
  const sendRes = runCospan(
    ['send', '--to', 'kiro', '--restricted', '--wait', '--prompt', 'Edit safely'],
    { cwd: repo }
  );
  assert.equal(sendRes.code, 0, sendRes.stderr);
  assert.match(sendRes.stdout, /sandbox=true trust_all=false trust_tools=none/);

  // Truncated finalText recovers from streamed chunks.
  const sendTrunc = runCospan(['send', '--to', 'kiro', '--wait', '--prompt', 'Long output'], {
    cwd: repo,
    env: { FAKE_KIRO_TRUNCATED: '1' },
  });
  assert.equal(sendTrunc.code, 0, sendTrunc.stderr);
  assert.match(sendTrunc.stdout, /prompt_echo=/);

  for (const [errEnv, re, expectDoctorHint] of [
    [{ FAKE_KIRO_UNAUTH: '1' }, /Not logged in/, true],
    [{ FAKE_KIRO_RUN_ERROR: '1' }, /Simulated kiro runError/, false],
    [{ FAKE_KIRO_INTERRUPTED: '1' }, /Simulated kiro interruption/, false],
    [{ FAKE_KIRO_DENIED: '1' }, /Tool execution denied by policy/, false],
    [{ FAKE_KIRO_MALFORMED_COMPLETION: '1' }, /stopReason/, false],
    [{ FAKE_KIRO_MISSING_COMPLETION: '1' }, /did not return a parseable JSON result/, false],
    [{ FAKE_KIRO_EMPTY_REPLY: '1' }, /non-empty finalText/, false],
    [{ FAKE_KIRO_NONZERO_AFTER_END: '1' }, /exited with code 1/, false],
  ]) {
    const w = runCospan(['send', '--to', 'kiro', '--wait', '--prompt', 'Fail'], {
      cwd: repo,
      env: errEnv,
    });
    assert.equal(w.code, 3, `${JSON.stringify(errEnv)}: ${w.stdout}`);
    assert.doesNotMatch(w.stdout, /status=done/);
    assert.match(w.stdout, re);
    assert.equal(w.stdout.includes('cospan doctor --check'), expectDoctorHint);
  }
});
