import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  acquireStartupGate,
  isStartupGateEnabled,
  resolveStartupGateDir,
} from '../../src/runtime/jobs/startup-gate.mjs';
import { agyAdapter } from '../../src/runtime/harnesses/agy.mjs';
import { COSPAN_BIN as BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { buildChildEnv, makeTempGitRepo, rmTree } from '../helpers/windows.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UNSET_GATE_ENV = ['COSPAN_STARTUP_GATE_DIR', 'COSPAN_STARTUP_GATE_HOLD_MS'];

function runCospan(args, { cwd, home, env = {} }) {
  const res = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: buildChildEnv(
      {
        AGY_BIN: FAKE_FILES.agy,
        COSPAN_HOME: home,
        COSPAN_CONFIG_DIR: home,
        COSPAN_NO_UPDATE_CHECK: '1',
        COSPAN_STARTUP_GATE: '1',
        ...env,
      },
      UNSET_GATE_ENV
    ),
  });
  return { code: res.status ?? -1, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function readEventLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitUntil(predicate, timeoutMs = 10_000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(stepMs);
  }
  return false;
}

test('startup gate defaults to darwin and honors env overrides', () => {
  assert.equal(isStartupGateEnabled({}, 'darwin'), true);
  assert.equal(isStartupGateEnabled({}, 'linux'), false);
  assert.equal(isStartupGateEnabled({}, 'win32'), false);
  assert.equal(isStartupGateEnabled({ COSPAN_STARTUP_GATE: '0' }, 'darwin'), false);
  assert.equal(isStartupGateEnabled({ COSPAN_STARTUP_GATE: '1' }, 'linux'), true);

  assert.equal(
    resolveStartupGateDir({ COSPAN_STARTUP_GATE_DIR: '/custom/locks', COSPAN_HOME: '/h' }),
    '/custom/locks'
  );
  assert.equal(
    resolveStartupGateDir({ COSPAN_HOME: '/custom/home' }),
    path.join('/custom/home', 'locks')
  );
  assert.equal(agyAdapter.startupGate?.isReady({ event: 'init' }), true);
  assert.equal(agyAdapter.startupGate?.isReady({ event: 'step_update' }), false);
});

test('acquireStartupGate serializes same target while keeping others independent', async () => {
  const lockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-gate-mutex-'));
  try {
    const first = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      pollMs: 15,
    });
    assert.equal(first.acquired, true);

    // Different target acquires immediately without waiting for agy.
    const other = await acquireStartupGate({
      target: 'claude',
      enabled: true,
      env: {},
      lockRoot,
      pollMs: 15,
    });
    assert.equal(other.acquired, true);
    other.release();

    let secondAcquired = false;
    const secondPromise = acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      pollMs: 15,
    }).then((handle) => {
      secondAcquired = true;
      return handle;
    });

    await sleep(80);
    assert.equal(secondAcquired, false, 'second agy worker must wait while lock is held');

    first.release();
    const second = await secondPromise;
    assert.equal(second.acquired, true);
    second.release();
    assert.equal(fs.existsSync(path.join(lockRoot, 'start-agy.lock')), false);
  } finally {
    rmTree(lockRoot);
  }
});

test('acquireStartupGate honors AbortSignal while queued and cleans candidate dir', async () => {
  const lockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-gate-abort-'));
  try {
    const holder = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      pollMs: 20,
    });
    const controller = new AbortController();
    const waiterPromise = acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      pollMs: 20,
      signal: controller.signal,
    });

    await sleep(50);
    controller.abort();
    const waiter = await waiterPromise;
    assert.equal(waiter.acquired, false);
    assert.equal(waiter.aborted, true);

    holder.release();
    assert.deepEqual(fs.readdirSync(lockRoot), []);
  } finally {
    rmTree(lockRoot);
  }
});

test('acquireStartupGate auto-releases on holdTimeoutMs safely', async () => {
  const lockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-gate-hold-'));
  try {
    const first = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      lockRoot,
      holdTimeoutMs: 120,
      pollMs: 15,
    });
    assert.equal(first.acquired, true);

    const second = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      lockRoot,
      holdTimeoutMs: 5000,
      pollMs: 15,
    });
    assert.equal(second.acquired, true);

    // Late release from the timed-out holder must not remove the new holder's lock.
    first.release();
    assert.equal(fs.existsSync(path.join(lockRoot, 'start-agy.lock')), true);

    second.release();
    assert.equal(fs.existsSync(path.join(lockRoot, 'start-agy.lock')), false);
  } finally {
    rmTree(lockRoot);
  }
});

test('acquireStartupGate reaps stale/empty locks and fails open cleanly', async () => {
  const lockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-gate-stale-'));
  try {
    const lockDir = path.join(lockRoot, 'start-agy.lock');

    // 1. Dead PID owner lock
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, 'owner-999999-dead0000'), '');
    const afterDead = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      pollMs: 15,
    });
    assert.equal(afterDead.acquired, true);
    afterDead.release();

    // 2. Live PID owner lock whose marker is older than staleMs
    fs.mkdirSync(lockDir);
    const oldMarker = path.join(lockDir, `owner-${process.pid}-1111aaaa`);
    fs.writeFileSync(oldMarker, '');
    const past = new Date(Date.now() - 5000);
    fs.utimesSync(oldMarker, past, past);
    const afterStale = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      staleMs: 200,
      pollMs: 15,
    });
    assert.equal(afterStale.acquired, true);
    afterStale.release();

    // 3. Empty lock directory left after crash mid-release
    fs.mkdirSync(lockDir);
    const afterEmpty = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      pollMs: 15,
    });
    assert.equal(afterEmpty.acquired, true);
    afterEmpty.release();

    // 4. Fail-open when waitTimeoutMs expires or lockRoot is not a directory
    const warnings = [];
    const holder = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      pollMs: 15,
    });
    const timedOut = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      waitTimeoutMs: 60,
      pollMs: 15,
      onWarn: (msg) => warnings.push(msg),
    });
    assert.equal(timedOut.acquired, false);
    assert.equal(timedOut.timedOut, true);
    assert.equal(warnings.length, 1);
    holder.release();

    const blockedPath = path.join(lockRoot, 'not-a-dir');
    fs.writeFileSync(blockedPath, 'x');
    const unavailable = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot: blockedPath,
      onWarn: (msg) => warnings.push(msg),
    });
    assert.equal(unavailable.acquired, false);
    assert.equal(warnings.length, 2);
  } finally {
    rmTree(lockRoot);
  }
});

test('queued waiters refresh candidate mtime so acquisition is not falsely reaped', async () => {
  const lockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-gate-refresh-'));
  try {
    const first = await acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      holdTimeoutMs: 5000,
      staleMs: 500,
      pollMs: 15,
    });
    assert.equal(first.acquired, true);

    // Second queues longer than staleMs (500ms) while first holds the lock (then gets reaped).
    const secondPromise = acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      holdTimeoutMs: 5000,
      staleMs: 500,
      pollMs: 15,
    });

    const second = await secondPromise;
    assert.equal(second.acquired, true);

    // Late release from the reaped first holder must not remove the second holder's lock.
    first.release();
    assert.equal(fs.existsSync(path.join(lockRoot, 'start-agy.lock')), true);

    // Third waiter must NOT immediately reap second's freshly acquired lock.
    let thirdAcquired = false;
    const thirdPromise = acquireStartupGate({
      target: 'agy',
      enabled: true,
      env: {},
      lockRoot,
      holdTimeoutMs: 5000,
      staleMs: 500,
      pollMs: 15,
    }).then((handle) => {
      thirdAcquired = true;
      return handle;
    });

    await sleep(120);
    assert.equal(
      thirdAcquired,
      false,
      'freshly acquired lock after long queue wait must not be falsely reaped as stale'
    );

    second.release();
    const third = await thirdPromise;
    assert.equal(third.acquired, true);
    third.release();
    assert.equal(fs.existsSync(path.join(lockRoot, 'start-agy.lock')), false);
  } finally {
    rmTree(lockRoot);
  }
});

test('concurrent agy jobs across repos serialize until init, then run in parallel', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-gate-e2e-'));
  const home = path.join(root, 'home');
  const repoA = makeTempGitRepo(path.join(root, 'a'));
  const repoB = makeTempGitRepo(path.join(root, 'b'));
  const logFile = path.join(root, 'events.jsonl');
  const barrierInit = path.join(root, 'release-a-init');
  const barrierDone = path.join(root, 'release-a-done');

  try {
    const sendA = runCospan(['send', '--to', 'agy', '--json', '--prompt', 'Task A'], {
      cwd: repoA,
      home,
      env: {
        COSPAN_STARTUP_GATE_HOLD_MS: '30000',
        FAKE_AGY_TAG: 'A',
        FAKE_AGY_EVENT_LOG: logFile,
        FAKE_AGY_PRE_INIT_WAIT_FILE: barrierInit,
        FAKE_AGY_POST_INIT_WAIT_FILE: barrierDone,
      },
    });
    assert.equal(sendA.code, 0, sendA.stderr);
    const jobA = JSON.parse(sendA.stdout).job_id;

    assert.equal(
      await waitUntil(() =>
        readEventLog(logFile).some((e) => e.tag === 'A' && e.phase === 'spawned')
      ),
      true,
      'Job A should spawn fake-agy and hold the startup gate before init'
    );

    const sendB = runCospan(['send', '--to', 'agy', '--json', '--prompt', 'Task B'], {
      cwd: repoB,
      home,
      env: {
        COSPAN_STARTUP_GATE_HOLD_MS: '30000',
        FAKE_AGY_TAG: 'B',
        FAKE_AGY_EVENT_LOG: logFile,
      },
    });
    assert.equal(sendB.code, 0, sendB.stderr);
    const jobB = JSON.parse(sendB.stdout).job_id;

    // Wait for B's worker to start, then verify B has NOT spawned fake-agy while A is pre-init.
    assert.equal(
      await waitUntil(() => {
        const st = runCospan(['status', jobB], { cwd: repoB, home });
        return st.code === 2 && Boolean(JSON.parse(st.stdout).worker_started_at);
      }),
      true
    );
    await sleep(250);
    assert.equal(
      readEventLog(logFile).some((e) => e.tag === 'B'),
      false,
      'Job B must not spawn fake-agy while Job A has not emitted init'
    );

    // Let Job A emit init (while staying alive waiting for barrierDone).
    fs.writeFileSync(barrierInit, 'go\n');

    // Job B should now spawn and finish completely while Job A is still running!
    const waitB = runCospan(['wait', jobB, '--timeout', '20s'], { cwd: repoB, home });
    assert.equal(waitB.code, 0, waitB.stderr);

    const eventsBeforeADone = readEventLog(logFile).map((e) => `${e.tag}:${e.phase}`);
    assert.deepEqual(eventsBeforeADone, ['A:spawned', 'A:init', 'B:spawned', 'B:init', 'B:done']);

    // Release Job A and confirm clean completion and lock cleanup.
    fs.writeFileSync(barrierDone, 'done\n');
    const waitA = runCospan(['wait', jobA, '--timeout', '20s'], { cwd: repoA, home });
    assert.equal(waitA.code, 0, waitA.stderr);
    assert.equal(fs.existsSync(path.join(home, 'locks', 'start-agy.lock')), false);
  } finally {
    fs.writeFileSync(barrierInit, 'cleanup\n');
    fs.writeFileSync(barrierDone, 'cleanup\n');
    rmTree(root);
  }
});

test('canceling an agy job queued on the startup gate never spawns agy', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-gate-cancel-'));
  const home = path.join(root, 'home');
  const repo = makeTempGitRepo(path.join(root, 'c'));
  const logA = path.join(root, 'a.jsonl');
  const logC = path.join(root, 'c.jsonl');
  const barrierInit = path.join(root, 'release-a-init');

  try {
    const sendA = runCospan(['send', '--to', 'agy', '--json', '--prompt', 'Holder A'], {
      cwd: repo,
      home,
      env: {
        COSPAN_STARTUP_GATE_HOLD_MS: '30000',
        FAKE_AGY_TAG: 'A',
        FAKE_AGY_EVENT_LOG: logA,
        FAKE_AGY_PRE_INIT_WAIT_FILE: barrierInit,
      },
    });
    assert.equal(sendA.code, 0, sendA.stderr);
    const jobA = JSON.parse(sendA.stdout).job_id;
    assert.equal(
      await waitUntil(() => readEventLog(logA).some((e) => e.phase === 'spawned')),
      true
    );

    const sendC = runCospan(['send', '--to', 'agy', '--json', '--prompt', 'Queued C'], {
      cwd: repo,
      home,
      env: {
        COSPAN_STARTUP_GATE_HOLD_MS: '30000',
        FAKE_AGY_TAG: 'C',
        FAKE_AGY_EVENT_LOG: logC,
      },
    });
    assert.equal(sendC.code, 0, sendC.stderr);
    const jobC = JSON.parse(sendC.stdout).job_id;

    assert.equal(
      await waitUntil(() => {
        const st = runCospan(['status', jobC], { cwd: repo, home });
        return st.code === 2 && Boolean(JSON.parse(st.stdout).worker_started_at);
      }),
      true
    );
    await sleep(150);
    assert.equal(fs.existsSync(logC), false, 'Job C must still be waiting on startup gate');

    const cancelC = runCospan(['cancel', jobC], { cwd: repo, home });
    assert.equal(cancelC.code, 0, cancelC.stderr);
    const waitC = runCospan(['wait', jobC, '--timeout', '20s'], { cwd: repo, home });
    assert.equal(waitC.code, 4, `expected canceled exit 4, got ${waitC.code}: ${waitC.stdout}`);
    assert.equal(fs.existsSync(logC), false, 'Canceled queued job must never spawn agy');

    fs.writeFileSync(barrierInit, 'go\n');
    const waitA = runCospan(['wait', jobA, '--timeout', '20s'], { cwd: repo, home });
    assert.equal(waitA.code, 0, waitA.stderr);
  } finally {
    fs.writeFileSync(barrierInit, 'cleanup\n');
    rmTree(root);
  }
});
