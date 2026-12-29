import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FAKE_BIN_ENV } from '../helpers/paths.mjs';
import { listWorkspaceBoard } from '../../src/hosts/sidebar/state.mjs';
import {
  buildChildEnv,
  FAKE_FILES,
  makeTempGitRepo,
  rmTree,
  runCospan,
} from '../helpers/windows.mjs';

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pi-cli-'));
  t.after(() => rmTree(root));
  const cwd = makeTempGitRepo(root);
  const home = path.join(root, 'cospan');
  const env = buildChildEnv({
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_NO_UPDATE_CHECK: '1',
    PI_BIN: FAKE_FILES.pi,
  });
  const run = (args, options = {}) =>
    runCospan(args, { cwd, input: options.input, env: { ...env, ...options.env } });
  return { cwd, home, run };
}

test('Pi routes ask, send, observe, and continue through the shared harness', (t) => {
  const { cwd, home, run } = setup(t);
  const prompt = '"quoted" @file | & %OS% ^ literal';
  const ask = run(['ask', '--to', 'pi', '--stdin'], { input: prompt });
  assert.equal(ask.code, 0, ask.stderr);
  assert.match(
    ask.stdout,
    /tools=read,grep,find,ls no_mcp=true no_extensions=true no_session=true offline=true/
  );
  assert.ok(ask.stdout.includes(prompt));

  const sent = run(['send', '--to', 'pi', '--raw', '--readonly', '--stdin', '--json'], {
    input: prompt,
  });
  assert.equal(sent.code, 0, sent.stderr);
  const { job_id: id } = JSON.parse(sent.stdout);
  const wait = run(['wait', id, '--timeout', '25s']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  assert.match(
    wait.stdout,
    /tools=read,grep,find,ls no_mcp=true no_extensions=true no_session=false offline=true/
  );
  const reportedCwd = / cwd=([^\r\n]+)/u.exec(wait.stdout)?.[1];
  assert.ok(reportedCwd && path.isAbsolute(reportedCwd), wait.stdout);
  assert.equal(fs.realpathSync.native(reportedCwd), fs.realpathSync.native(cwd));
  assert.ok(wait.stdout.includes(prompt));

  const obs = JSON.parse(run(['observe', id]).stdout);
  assert.equal(obs.native.stop_reason, 'stop');
  const session = /interactive_resume: pi --session ([a-f0-9-]+)/.exec(wait.stdout)?.[1];
  assert.ok(session, wait.stdout);
  const olderHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = home;
  try {
    const job = listWorkspaceBoard(cwd).jobs.find((item) => item.id === id);
    assert.equal(job.target, 'pi');
    assert.equal(job.shared_skill, true);
  } finally {
    if (olderHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = olderHome;
  }

  const resumed = run([
    'continue',
    '--id',
    id,
    '--wait',
    '--model',
    'provider/custom',
    '--effort',
    'off',
    '--prompt',
    'Follow up',
  ]);
  assert.equal(resumed.code, 0, resumed.stdout + resumed.stderr);
  assert.match(resumed.stdout, /pi_model=provider\/custom thinking=off/);
  assert.ok(resumed.stdout.includes('resumed=true session=' + session));

  const writable = run(['send', '--to', 'pi', '--wait', '--prompt', 'Write']);
  assert.equal(writable.code, 0, writable.stdout + writable.stderr);
  assert.match(writable.stdout, /tools=default no_mcp=false no_extensions=false/);
  assert.match(writable.stdout, /offline=false/);
});

test('doctor ping reports restricted Pi while collecting other target results', (t) => {
  const { home, run } = setup(t);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ permissions: 'restricted' }));
  const doctor = run(['doctor', '--offline', '--ping', '--json'], { env: FAKE_BIN_ENV });
  assert.equal(doctor.code, 0, doctor.stderr || doctor.stdout);
  const { pings } = JSON.parse(doctor.stdout);
  assert.deepEqual(pings.pi, {
    ok: false,
    latency_ms: 0,
    error: 'Pi does not support --restricted because it has no native sandbox.',
  });
  assert.equal(pings.codex.ok, true, JSON.stringify(pings.codex));
});

test('Pi failures from exit-zero streams surface in job results', (t) => {
  const { run } = setup(t);
  for (const [failure, detail] of [
    ['provider', /Pi model request failed/],
    ['missing', /did not return a parseable JSON result/],
  ]) {
    const result = run(['send', '--to', 'pi', '--wait', '--prompt', 'Fails'], {
      env: { FAKE_PI_FAIL: failure },
    });
    assert.equal(result.code, 3, result.stdout + result.stderr);
    assert.match(result.stdout, detail);
    assert.doesNotMatch(result.stdout, /status=done/);
  }
});

test('Pi session write failures keep only a previously saved conversation ID', (t) => {
  const { run } = setup(t);
  const sent = run(['send', '--to', 'pi', '--json', '--prompt', 'Start a session']);
  assert.equal(sent.code, 0, sent.stderr);
  const { job_id: savedJob } = JSON.parse(sent.stdout);
  const saved = run(['wait', savedJob, '--timeout', '25s']);
  assert.equal(saved.code, 0, saved.stdout + saved.stderr);
  const savedId = /interactive_resume: pi --session ([a-f0-9-]+)/.exec(saved.stdout)?.[1];
  assert.ok(savedId, saved.stdout);

  for (const [args, expectedId] of [
    [['send', '--to', 'pi'], null],
    [['continue', '--id', savedJob], savedId],
  ]) {
    const failed = run([...args, '--json', '--prompt', 'Write fails'], {
      env: { FAKE_PI_FAIL: 'session-write' },
    });
    assert.equal(failed.code, 0, failed.stderr);
    const { job_id: id } = JSON.parse(failed.stdout);
    const wait = run(['wait', id, '--timeout', '25s']);
    assert.equal(wait.code, 3, wait.stdout + wait.stderr);
    assert.match(wait.stdout, /EACCES/);
    const observe = run(['observe', id]);
    assert.equal(observe.code, 3, observe.stdout + observe.stderr);
    const snapshot = JSON.parse(observe.stdout);
    assert.equal(snapshot.conversation_id, expectedId);
    if (expectedId) assert.match(snapshot.recovery.continue, /cospan continue --id/);
    else assert.equal(snapshot.recovery.continue, null);
  }
});

test('Pi timeouts offer continuation only after a saved session is confirmed or resumed', (t) => {
  const { run } = setup(t);
  const timeoutArgs = ['--timeout', '3s', '--json', '--prompt', 'Timeout Pi'];
  function runToTimeout(args, hangAt) {
    const sent = run([...args, ...timeoutArgs], { env: { FAKE_PI_HANG_AT: hangAt } });
    assert.equal(sent.code, 0, sent.stderr);
    const { job_id: id } = JSON.parse(sent.stdout);
    const wait = run(['wait', id, '--timeout', '25s']);
    const observe = run(['observe', id]);
    assert.equal(observe.code, wait.code, observe.stdout + observe.stderr);
    const snapshot = JSON.parse(observe.stdout);
    assert.equal(snapshot.reason, 'hard_timeout', wait.stdout + wait.stderr);
    const events = fs
      .readFileSync(snapshot.details.raw_output, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.equal(events[0]?.type, 'session');
    if (hangAt === 'session') assert.equal(events.length, 1);
    return { id, wait, snapshot, sessionId: events[0].id };
  }

  const fresh = runToTimeout(['send', '--to', 'pi'], 'session');
  assert.equal(fresh.wait.code, 3, fresh.wait.stdout + fresh.wait.stderr);
  assert.equal(fresh.snapshot.conversation_id, null);
  assert.equal(fresh.snapshot.recovery.continue, null);

  const confirmed = runToTimeout(['send', '--to', 'pi'], 'assistant');
  assert.equal(confirmed.wait.code, 5, confirmed.wait.stdout + confirmed.wait.stderr);
  assert.equal(confirmed.snapshot.conversation_id, confirmed.sessionId);
  assert.match(confirmed.snapshot.recovery.continue, /cospan continue --id/);

  const resumed = runToTimeout(['continue', '--id', confirmed.id], 'session');
  assert.equal(resumed.wait.code, 5, resumed.wait.stdout + resumed.wait.stderr);
  assert.equal(resumed.snapshot.conversation_id, confirmed.sessionId);
  assert.equal(resumed.sessionId, confirmed.sessionId);
});
