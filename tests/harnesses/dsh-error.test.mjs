import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { dshAdapter } from '../../src/runtime/harnesses/dsh.mjs';
import { formatCliFailure } from '../../src/runtime/jobs/diagnostics.mjs';
import { COSPAN_BIN as BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

const FAKE_DSH = FAKE_FILES.dsh;

test('dsh Windows ACL hint is limited to restricted DLL initialization failures', () => {
  const message = 'Shell failed';
  const format = (overrides) =>
    formatCliFailure(message, 'custom.exe', {
      adapter: dshAdapter,
      platform: 'win32',
      permissions: 'restricted',
      ...overrides,
    });

  // The adapter hook keys off the exit code alone, never `native.target`.
  for (const exit_code of [3221225794, -1073741502]) {
    assert.match(format({ native: { exit_code } }), /^Shell failed\n.*Windows ACL.*--unrestricted/);
    assert.match(format({ native: { target: 'codex', exit_code } }), /Windows ACL/);
    assert.equal(format({ native: { exit_code }, permissions: 'unrestricted' }), message);
    assert.equal(format({ native: { exit_code }, platform: 'linux' }), message);
  }
  for (const stderr of ['exit 0xC0000142', 'exit 3221225794', 'exit -1073741502']) {
    assert.match(format({ stderr }), /Windows ACL/);
    assert.equal(format({ stderr, permissions: 'unrestricted' }), message);
    assert.equal(format({ stderr, platform: 'linux' }), message);
    // diagnostics.mjs stays harness-agnostic: no adapter hook means no hint.
    assert.equal(format({ stderr, adapter: undefined }), message);
    assert.equal(format({ stderr, adapter: { id: 'codex' } }), message);
  }
  const msgWithCode = 'Shell failed with 0xC0000142';
  assert.match(
    formatCliFailure(msgWithCode, 'custom.exe', {
      adapter: dshAdapter,
      platform: 'win32',
      permissions: 'restricted',
    }),
    /^Shell failed with 0xC0000142\n.*Windows ACL/
  );
  for (const stderr of [
    'exit -3221225794',
    'exit id-1073741502',
    'exit 0xC00001420',
    'exit 32212257940',
  ]) {
    assert.equal(format({ stderr }), message);
  }
  assert.equal(format({}), message);
  assert.equal(formatCliFailure(message, 'custom.exe'), message);
  assert.equal(formatCliFailure(message, 'custom.exe', {}), message);
  assert.equal(
    formatCliFailure(message, 'custom.exe', {
      adapter: { formatFailureHint: () => 'Custom adapter hint' },
    }),
    'Shell failed\nCustom adapter hint'
  );
});

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-dsh-err-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# temp repo\n');
  spawnSync('git', ['add', 'README.md'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

function runCospanDsh(args, { cwd, env = {} }) {
  const cfgDir = `${cwd}-cospan-cfg`;
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      DSH_BIN: FAKE_DSH,
      DSH_HOME: path.join(cfgDir, 'dsh'),
      COSPAN_HOME: cfgDir,
      COSPAN_CONFIG_DIR: cfgDir,
      ...env,
    },
  });
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

test('dsh terminal final errors surface reason instead of empty done', () => {
  const s1 = dshAdapter.createStreamSession();
  s1.acceptEvent({
    type: 'final',
    sessionId: 'dsh-e1',
    reason: { kind: 'error', error: { message: 'no API key' } },
  });
  const fin1 = s1.finalize(0);
  assert.equal(fin1.payload, null);
  assert.equal(fin1.streamFailure, 'no API key');
  assert.equal(fin1.native.stream_error, 'no API key');

  const s2 = dshAdapter.createStreamSession();
  s2.acceptEvent({ type: 'final', reason: { kind: 'error', message: 'provider timeout' } });
  const fin2 = s2.finalize(0);
  assert.equal(fin2.payload, null);
  assert.equal(fin2.streamFailure, 'provider timeout');

  const s3 = dshAdapter.createStreamSession();
  s3.acceptEvent({ type: 'text', delta: 'partial ' });
  s3.acceptEvent({ type: 'final', reason: { kind: 'error', error: 'quota exceeded' } });
  const fin3 = s3.finalize(0);
  assert.equal(fin3.payload, null);
  assert.equal(fin3.streamFailure, 'quota exceeded');

  const s4 = dshAdapter.createStreamSession();
  s4.acceptEvent({ type: 'final', reason: { kind: 'error' }, text: 'fallback text error' });
  const fin4 = s4.finalize(0);
  assert.equal(fin4.payload, null);
  assert.equal(fin4.streamFailure, 'fallback text error');

  // Empty error object or null on an otherwise successful final must not falsely fail
  for (const okErr of [{}, null]) {
    const okSess = dshAdapter.createStreamSession();
    okSess.acceptEvent({ type: 'final', text: 'all good', error: okErr });
    const okFin = okSess.finalize(0);
    assert.equal(okFin.streamFailure, null);
    assert.equal(okFin.payload.response, 'all good');
  }

  assert.throws(
    () =>
      dshAdapter.parseForegroundOutput({
        stdout:
          JSON.stringify({
            type: 'final',
            reason: { kind: 'error', error: { message: 'ask final error' } },
          }) + '\n',
        stderr: '',
        exitCode: 0,
      }),
    /ask final error/
  );
});

test('dsh explicit error flags and prior stream error preservation', () => {
  const cases = [
    [{ type: 'final', isError: true, message: 'flag camelCase error' }, 'flag camelCase error'],
    [{ type: 'final', is_error: true, text: 'flag snake_case error' }, 'flag snake_case error'],
    [{ type: 'final', error: 'top-level string error' }, 'top-level string error'],
    [{ type: 'final', error: { message: 'top-level object error' } }, 'top-level object error'],
  ];
  for (const [ev, expected] of cases) {
    const sess = dshAdapter.createStreamSession();
    sess.acceptEvent(ev);
    const fin = sess.finalize(0);
    assert.equal(fin.payload, null);
    assert.equal(fin.streamFailure, expected);
  }

  const prior = dshAdapter.createStreamSession();
  prior.acceptEvent({ type: 'error', message: '401 Unauthorized' });
  prior.acceptEvent({ type: 'final', reason: { kind: 'error' } });
  const priorFin = prior.finalize(0);
  assert.equal(priorFin.payload, null);
  assert.equal(priorFin.streamFailure, '401 Unauthorized');
});

test('dsh runtime ask and send->wait fail when CLI exits 0 with final error', () => {
  const repo = makeTempGitRepo();
  const env = { FAKE_DSH_FINAL_ERROR: '1' };
  try {
    const askRes = runCospanDsh(['ask', '--to', 'dsh', '--prompt', 'ping'], { cwd: repo, env });
    assert.equal(askRes.code, 1, askRes.stderr);
    assert.match(askRes.stderr, /Simulated dsh final error/);

    const sendRes = runCospanDsh(['send', '--to', 'dsh', '--json', '--prompt', 'check'], {
      cwd: repo,
      env,
    });
    assert.equal(sendRes.code, 0, sendRes.stderr);
    const { job_id: jobId } = JSON.parse(sendRes.stdout);

    const waitRes = runCospanDsh(['wait', jobId, '--timeout', '10s'], { cwd: repo, env });
    assert.equal(waitRes.code, 3, waitRes.stdout);
    assert.match(waitRes.stdout, /Simulated dsh final error/);
    assert.doesNotMatch(waitRes.stdout, /status=done/);
  } finally {
    rmTree(repo);
    rmTree(`${repo}-cospan-cfg`);
  }
});
