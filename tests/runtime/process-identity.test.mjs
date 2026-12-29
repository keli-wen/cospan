import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseLinuxProcStat } from '../../src/runtime/jobs/linux-proc.mjs';
import {
  bornAfterParent,
  isInspectionUnavailable,
  isProcessIdentityAlive,
  parseBorn,
  processIdentity,
  processTable,
  sameBorn,
  stopExecution,
} from '../../src/runtime/jobs/process-tree.mjs';
import { liveJobStatus, updateState } from '../../src/runtime/jobs/store.mjs';
import { createDescendantTracker } from '../../src/runtime/jobs/stream-worker.mjs';
import {
  requestSafeJobCancellation,
  terminateVerifiedWorker,
} from '../../src/runtime/jobs/tree.mjs';
import { wireWorkerCancelSignal } from '../../src/runtime/jobs/worker-shared.mjs';
import { rmTree } from '../helpers/windows.mjs';

const owner = { pid: 42, parent: 1, group: 42, born: 'ticks:123' };
const wallClock = 'Thu Jan  1 00:00:01 1970';

function statLine({ pid = 42, comm = 'node', parent = 1, group = 42, start = '123' } = {}) {
  const middleFields = Array(16).fill('0').join(' ');
  return `${pid} (${comm}) S ${parent} ${group} ${middleFields} ${start} 4096 1\n`;
}

function fsError(code) {
  return Object.assign(new Error(code), { code });
}

function callArgs(mock) {
  return mock.mock.calls.map((entry) => entry.arguments);
}

test('Linux stat parser preserves starttime across command names and large tick counts', () => {
  for (const comm of ['node', 'node worker', '((foo) bar))', 'one\ntwo)three']) {
    assert.deepEqual(parseLinuxProcStat(statLine({ comm })), owner, comm);
  }
  assert.deepEqual(
    parseLinuxProcStat(statLine({ parent: 0, group: 0, start: '018446744073709551615' })),
    { ...owner, parent: 0, group: 0, born: 'ticks:18446744073709551615' }
  );
  assert.equal(parseLinuxProcStat(statLine({ start: '0' })).born, 'ticks:0');
});

test('Linux stat parser rejects malformed rows and non-integer identity fields', () => {
  for (const row of [
    null,
    '',
    '42 (node) S 1 42',
    statLine().replace('(node)', 'node'),
    statLine().replace('(node) S', '(node)S'),
    statLine().replace(') S ', ') 12 '),
    statLine({ pid: '0' }),
    statLine({ pid: '42x' }),
    statLine({ pid: '9007199254740992' }),
    statLine({ parent: '-1' }),
    statLine({ group: '42.5' }),
    statLine({ group: '9007199254740992' }),
    statLine({ start: '-1' }),
    statLine({ start: '12x' }),
  ]) {
    assert.equal(parseLinuxProcStat(row), null, String(row));
  }
});

test('Linux processTable skips transient errors and invalid rows without calling ps', (t) => {
  const failures = ['ENOENT', 'ESRCH', 'EACCES', 'EPERM'];
  const procFs = {
    readdirSync: t.mock.fn(() => ['42', '43', '44', '45', '46', '47', '48', '49', 'self', 'stat']),
    readFileSync: t.mock.fn((file) => {
      const pid = Number(file.split('/')[2]);
      if (pid === 42) return statLine();
      if (pid === 47) return 'bad stat';
      if (pid === 48) return statLine({ pid: 99 });
      if (pid === 49) return statLine({ pid, parent: 42, start: '124' });
      throw fsError(failures[pid - 43]);
    }),
  };
  const runner = t.mock.fn();
  assert.deepEqual(processTable({ platform: 'linux', procFs, runner }), [
    owner,
    { pid: 49, parent: 42, group: 42, born: 'ticks:124' },
  ]);
  assert.deepEqual(callArgs(procFs.readdirSync), [['/proc']]);
  assert.deepEqual(
    callArgs(procFs.readFileSync),
    Array.from({ length: 8 }, (_, i) => [`/proc/${i + 42}/stat`, 'utf8'])
  );
  assert.equal(runner.mock.callCount(), 0);
  assert.equal(isInspectionUnavailable(), false);
});

test('Linux processIdentity reads only the requested stat on success', (t) => {
  const procFs = {
    readFileSync: t.mock.fn(() => statLine()),
    readdirSync: t.mock.fn(),
    accessSync: t.mock.fn(),
  };
  const runner = t.mock.fn();
  const options = { platform: 'linux', procFs, runner };
  assert.deepEqual(processIdentity(42, options), owner);
  assert.equal(processIdentity(1, options), null);
  assert.deepEqual(callArgs(procFs.readFileSync), [['/proc/42/stat', 'utf8']]);
  assert.equal(procFs.readdirSync.mock.callCount(), 0);
  assert.equal(procFs.accessSync.mock.callCount(), 0);
  assert.equal(runner.mock.callCount(), 0);
});

test('Linux processIdentity leaves inspection available for a missing or inaccessible PID', (t) => {
  for (const code of ['ENOENT', 'ESRCH', 'EACCES', 'EPERM']) {
    const procFs = {
      readFileSync: t.mock.fn(() => {
        throw fsError(code);
      }),
      readdirSync: t.mock.fn(),
      accessSync: t.mock.fn(),
    };
    const runner = t.mock.fn();
    assert.equal(processIdentity(42, { platform: 'linux', procFs, runner }), null, code);
    assert.deepEqual(callArgs(procFs.readFileSync), [['/proc/42/stat', 'utf8']]);
    assert.deepEqual(callArgs(procFs.accessSync), [['/proc/self/stat', fs.constants.R_OK]]);
    assert.equal(procFs.readdirSync.mock.callCount(), 0);
    assert.equal(runner.mock.callCount(), 0);
    assert.equal(isInspectionUnavailable(), false);
  }
});

test('Linux process table and identity fall back to ps when procfs is unavailable', (t) => {
  const cases = [
    { code: 'ENOENT' },
    { code: 'EACCES' },
    { code: 'ENOENT', entries: [] },
    { code: 'EACCES', entries: ['42', 'self'] },
  ];
  for (const { code, entries } of cases) {
    const fail = () => {
      throw fsError(code);
    };
    const procFs = {
      readdirSync: t.mock.fn(entries ? () => entries : fail),
      readFileSync: fail,
      accessSync: fail,
    };
    const runner = t.mock.fn(() => ({ status: 0, stdout: ` 42 1 42 ${wallClock}\n` }));
    const options = { platform: 'linux', procFs, runner };
    const identity = { ...owner, born: wallClock };
    assert.deepEqual(processTable(options), [identity]);
    assert.deepEqual(callArgs(procFs.readdirSync), [['/proc']]);
    procFs.readdirSync.mock.resetCalls();
    assert.deepEqual(processIdentity(42, options), identity);
    assert.equal(procFs.readdirSync.mock.callCount(), 0);
    assert.equal(runner.mock.callCount(), 2);
    for (const [command, args, spawnOptions] of callArgs(runner)) {
      assert.equal(command, 'ps');
      assert.deepEqual(args, ['-axo', 'pid=,ppid=,pgid=,lstart=']);
      assert.equal(spawnOptions.windowsHide, true);
    }
    assert.equal(isInspectionUnavailable(), false);
  }
});

test('born comparisons preserve wall time precision and isolate Linux ticks', () => {
  const iso = '1970-01-01T00:00:01.0000000Z';
  const legacy = `${wallClock} GMT`;
  const ticks = 'ticks:18446744073709551615';
  const previousTick = 'ticks:18446744073709551614';
  const afterParent = (child, parent) => bornAfterParent({ born: child }, { born: parent });

  assert.equal(parseBorn(iso), 10_000_000n);
  assert.equal(parseBorn(legacy), 10_000_000n);
  assert.equal(parseBorn('19700101000001.000000+000'), 10_000_000n);
  assert.equal(parseBorn(ticks), null);
  assert.equal(sameBorn(iso, legacy), true);
  assert.equal(sameBorn(iso, 'Thu Jan  1 00:00:02 1970 GMT'), false);
  assert.equal(sameBorn(ticks, ticks), true);
  assert.equal(sameBorn(ticks, 'ticks:018446744073709551615'), true);
  assert.equal(sameBorn(ticks, previousTick), false);
  assert.equal(afterParent(ticks, ticks), true);
  assert.equal(afterParent(ticks, previousTick), true);
  assert.equal(afterParent(previousTick, ticks), false);

  for (const wall of [iso, legacy]) {
    assert.equal(sameBorn('ticks:10000000', wall), false);
    assert.equal(sameBorn(wall, 'ticks:10000000'), false);
    assert.equal(afterParent('ticks:0', wall), true);
    assert.equal(afterParent(wall, ticks), true);
  }
  for (const invalid of ['ticks:', 'ticks:bad', 'ticks:-1', 'ticks:+1', 'ticks:1\n', 'ticks:1.0']) {
    assert.equal(parseBorn(invalid), null, invalid);
    assert.equal(sameBorn(invalid, invalid), false, invalid);
    assert.equal(afterParent(invalid, ticks), true, invalid);
    assert.equal(afterParent(ticks, invalid), true, invalid);
  }
  assert.equal(afterParent('unknown', ticks), true);
  assert.equal(afterParent(ticks, undefined), true);
});

test('tracker keeps reparented descendants and rejects reused PIDs', () => {
  const child = { pid: 43, parent: owner.pid, group: 43, born: 'ticks:124' };
  const groupMember = { pid: 44, parent: 1, group: owner.pid, born: 'ticks:125' };
  let rows = [owner, child];
  const tracker = createDescendantTracker(
    () => owner.pid,
    () => rows
  );
  tracker.track();
  assert.deepEqual(tracker.getKnown(), [child]);

  const reparented = { ...child, parent: 1, born: 'ticks:0124' };
  rows = [{ ...owner, born: 'ticks:0123' }, reparented, groupMember];
  tracker.track();
  assert.deepEqual(tracker.getKnown(), [child, groupMember]);

  rows = [
    { ...owner, born: 'ticks:200' },
    { ...reparented, born: 'ticks:201' },
    { ...groupMember, pid: 45, born: 'ticks:202' },
  ];
  tracker.track();
  assert.deepEqual(tracker.getKnown(), []);
});

test('fallback snapshots retain tracked descendants until procfs can verify them', async (t) => {
  const child = { pid: 43, parent: owner.pid, group: 43, born: 'ticks:124' };
  const bystander = { pid: 44, parent: 1, group: owner.pid, born: wallClock };
  const fallback = [{ ...owner, born: wallClock }, { ...child, born: wallClock }, bystander];
  let rows = [owner, child];
  const tracker = createDescendantTracker(
    () => owner.pid,
    () => rows
  );
  tracker.track();
  rows = [bystander];
  tracker.track();
  rows = fallback;
  tracker.track();
  assert.deepEqual(tracker.getKnown(), [child]);

  const killPid = t.mock.method(process, 'kill', () => {});
  const killGroup = t.mock.fn();
  await stopExecution(tracker.getRoot(), tracker.getKnown(), () => fallback, 0, killGroup);
  assert.equal(killPid.mock.callCount(), 0);
  assert.equal(killGroup.mock.callCount(), 0);

  const recovered = [{ ...child, parent: 1 }];
  const snapshots = [fallback, recovered];
  await stopExecution(tracker.getRoot(), tracker.getKnown(), () => snapshots.shift(), 0, killGroup);
  assert.deepEqual(callArgs(killPid), [[child.pid, 'SIGKILL']]);
  assert.equal(killGroup.mock.callCount(), 0);
});

test('a root captured by ps keeps tracking and cleaning up after procfs recovers', async (t) => {
  const root = { ...owner, born: wallClock };
  const child = { pid: 43, parent: root.pid, group: 43, born: 'Thu Jan  1 00:00:02 1970' };
  let procAvailable = false;
  let psRows = [root];
  const procFs = {
    readdirSync: t.mock.fn(() => {
      if (!procAvailable) throw fsError('EACCES');
      return ['42', '43'];
    }),
    readFileSync(file) {
      return file === '/proc/42/stat'
        ? statLine()
        : statLine({ pid: child.pid, parent: root.pid, group: child.group, start: '124' });
    },
  };
  const runner = t.mock.fn(() => ({
    status: 0,
    stdout: psRows
      .map(({ pid, parent, group, born }) => `${pid} ${parent} ${group} ${born}`)
      .join('\n'),
  }));
  const table = (options) => processTable({ platform: 'linux', procFs, runner, ...options });
  const tracker = createDescendantTracker(() => root.pid, table);
  tracker.track();
  assert.deepEqual(tracker.getRoot(), root);
  assert.deepEqual(tracker.getKnown(), []);

  procAvailable = true;
  psRows = [root, child];
  assert.deepEqual(
    table().map((row) => row.born),
    [owner.born, 'ticks:124']
  );
  procFs.readdirSync.mock.resetCalls();
  tracker.track();
  assert.deepEqual(tracker.getKnown(), [child]);

  const killPid = t.mock.method(process, 'kill', () => {});
  const killGroup = t.mock.fn();
  await stopExecution(root, tracker.getKnown(), table, 0, killGroup);
  assert.deepEqual(
    callArgs(killPid).filter(([pid]) => pid === child.pid),
    [
      [child.pid, 'SIGTERM'],
      [child.pid, 'SIGKILL'],
    ]
  );

  const reusedRoot = { ...root, born: 'Thu Jan  1 00:00:03 1970' };
  const unrelated = { ...child, pid: 44, group: root.pid, born: reusedRoot.born };
  psRows = [reusedRoot, { ...child, parent: 1 }, unrelated];
  tracker.track();
  assert.deepEqual(tracker.getKnown(), [child]);
  killPid.mock.resetCalls();
  killGroup.mock.resetCalls();
  await stopExecution(root, tracker.getKnown(), table, 0, killGroup);
  assert.deepEqual(callArgs(killPid), [
    [child.pid, 'SIGTERM'],
    [child.pid, 'SIGKILL'],
  ]);
  assert.equal(killGroup.mock.callCount(), 0);
  assert.equal(procFs.readdirSync.mock.callCount(), 0);
});

test('liveJobStatus rejects a reused PID but keeps the actual worker running', () => {
  // Keep the OS process alive throughout. Only the saved creation time changes.
  const pid = process.pid;
  const current = processIdentity(pid);
  assert.ok(current?.born && current.born !== 'unknown', 'expected a native process identity');
  const job = { pid, status: 'running', started_at: new Date(Date.now() - 1000).toISOString() };
  const status = (worker_identity) => liveJobStatus({ ...job, worker_identity });
  assert.equal(status(current), 'running');
  assert.equal(status(null), 'running');
  assert.equal(status({ pid, born: 'unknown' }), 'running');
  assert.equal(status({ pid, born: '2026-09-12T21:05:00...' }), 'running');

  const born = current.born.startsWith('ticks:') ? 'ticks:0' : '2000-01-01T00:00:00Z';
  assert.equal(status({ pid, born }), 'error', 'the PID belongs to a different process');
  assert.equal(status(current), 'running', 'a stale record must not poison the live worker');
});

test('job cancellation verifies a saved Linux ps identity against ps', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-legacy-cancel-'));
  const prevHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = path.join(dir, 'home');
  t.after(() => {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    rmTree(dir);
  });
  const job = {
    id: 'legacy',
    status: 'running',
    pid: process.pid,
    worker_identity: { pid: process.pid, born: wallClock },
    worker_started_at: wallClock,
    spec_file: path.join(dir, 'legacy.spec.json'),
  };
  updateState((state) => state.jobs.push(job), dir);
  const procFs = { readFileSync: t.mock.fn(() => statLine({ pid: job.pid })) };
  let psBorn = 'Thu Jan  1 00:00:02 1970';
  const runner = t.mock.fn(() => ({ status: 0, stdout: `${job.pid} 1 ${job.pid} ${psBorn}\n` }));
  const opts = {
    getProcessIdentity: (pid, lookup) =>
      processIdentity(pid, { platform: 'linux', procFs, runner, ...lookup }),
  };
  const mismatch = requestSafeJobCancellation(job.id, dir, opts);
  assert.equal(mismatch.job.reason, 'worker_pid_reused');
  assert.equal(mismatch.changed, false);
  assert.equal(fs.existsSync(`${job.spec_file}.cancel`), false);

  job.id = 'matching';
  updateState((state) => state.jobs.push(job), dir);
  psBorn = wallClock;
  const accepted = requestSafeJobCancellation(job.id, dir, opts);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.changed, true);
  assert.equal(fs.existsSync(`${job.spec_file}.cancel`), true);
  assert.equal(runner.mock.callCount(), 2);
  assert.equal(procFs.readFileSync.mock.callCount(), 0);

  const incomparable = { getProcessIdentity: (pid) => ({ pid, born: owner.born }) };
  assert.equal(requestSafeJobCancellation(job.id, dir, incomparable).ok, true);
  const truncated = { getProcessIdentity: (pid) => ({ pid, born: '1970-01-01T00:00...' }) };
  const unverified = requestSafeJobCancellation(job.id, dir, truncated);
  assert.equal(unverified.job.status, 'running');
  assert.equal(unverified.job.reason, undefined);
  const killPid = t.mock.method(process, 'kill', () => {});
  terminateVerifiedWorker(job, truncated);
  terminateVerifiedWorker(job, incomparable);
  assert.equal(killPid.mock.callCount(), 0);
  terminateVerifiedWorker(job, opts);
  assert.deepEqual(callArgs(killPid), process.platform === 'win32' ? [] : [[job.pid, 'SIGTERM']]);
});

test('stopExecution signals only groups with matching tracked identities', async (t) => {
  const root = { pid: process.pid + 1, parent: 1, group: process.pid + 1, born: 'ticks:10' };
  const child = { pid: root.pid + 1, parent: 1, group: root.pid, born: 'ticks:11' };
  const killPid = t.mock.method(process, 'kill', () => {});
  const killGroup = t.mock.fn();
  const equivalent = [
    { ...root, born: 'ticks:010' },
    { ...child, born: 'ticks:011' },
  ];
  await stopExecution(root, [child], () => equivalent, 0, killGroup);
  assert.deepEqual(callArgs(killGroup), [
    [root.pid, 'SIGTERM'],
    [root.pid, 'SIGKILL'],
  ]);
  assert.equal(killPid.mock.callCount(), 4);

  killGroup.mock.resetCalls();
  killPid.mock.resetCalls();
  const reused = [{ ...root, born: 'ticks:20' }, child];
  await stopExecution(root, [child], () => reused, 0, killGroup);
  assert.equal(killGroup.mock.callCount(), 0);
  assert.deepEqual(callArgs(killPid), [
    [child.pid, 'SIGTERM'],
    [child.pid, 'SIGKILL'],
  ]);

  const unowned = [
    { ...child, group: child.pid },
    { pid: child.pid + 1, group: root.pid },
  ];
  await stopExecution(root, [child], () => unowned, 0, killGroup);
  assert.equal(killGroup.mock.callCount(), 0);
});

test('worker owner polling aborts on the first identity check that sees PID reuse', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-owner-identity-'));
  t.after(() => rmTree(dir));
  let start = '123';
  const procFs = { readFileSync: t.mock.fn(() => statLine({ start })) };
  const runner = t.mock.fn();
  const getProcessIdentity = (pid) => processIdentity(pid, { platform: 'linux', procFs, runner });
  const isPidAlive = () => true;
  const onAbort = t.mock.fn();
  const guard = wireWorkerCancelSignal(path.join(dir, 'worker.spec.json'), onAbort, {
    ownerPid: owner.pid,
    ownerIdentity: owner,
    pollMs: 60_000,
    isPidAlive,
    getProcessIdentity,
  });
  t.after(() => guard.dispose());
  assert.equal(
    isProcessIdentityAlive(owner.pid, owner, { isPidAlive, getProcessIdentity: () => null }),
    true
  );
  assert.equal(
    isProcessIdentityAlive(owner.pid, owner, {
      isPidAlive,
      getProcessIdentity: () => ({ ...owner, born: wallClock }),
    }),
    true
  );
  const poll = () => {
    for (let i = 0; i < 10; i++) guard.checkCancel();
    assert.equal(guard.controller.signal.aborted, false);
  };
  poll();
  poll();
  assert.equal(procFs.readFileSync.mock.callCount(), 2);
  start = '124';
  guard.checkCancel();
  assert.equal(guard.controller.signal.aborted, true);
  assert.equal(procFs.readFileSync.mock.callCount(), 3);
  assert.equal(onAbort.mock.callCount(), 1);
  assert.equal(runner.mock.callCount(), 0);
});

test('worker warns when the required ps snapshot times out after root capture', async (t) => {
  // Inspection warnings are sticky within a worker. Use a fresh module instance for this case.
  const inspection = await import('../../src/runtime/jobs/process-tree.mjs?required-ps-timeout');
  const pid = process.pid + 1;
  let procAvailable = false;
  const procFs = {
    readdirSync() {
      if (!procAvailable) throw fsError('EACCES');
      return [String(pid)];
    },
    readFileSync: () => statLine({ pid, group: pid }),
  };
  const runner = () =>
    procAvailable
      ? { status: null, error: fsError('ETIMEDOUT') }
      : { status: 0, stdout: `${pid} 1 ${pid} ${wallClock}\n` };
  const table = (options) =>
    inspection.processTable({ platform: 'linux', procFs, runner, ...options });
  const tracker = createDescendantTracker(() => pid, table);
  tracker.track();
  assert.equal(tracker.getRoot()?.born, wallClock);
  assert.equal(inspection.isInspectionUnavailable(), false);

  procAvailable = true;
  assert.equal(table()[0].born, 'ticks:123');
  const warn = t.mock.method(process.stderr, 'write', () => true);
  assert.equal(tracker.track(), null);
  assert.equal(inspection.isInspectionUnavailable(), true);
  assert.match(callArgs(warn)[0][0], /cospan warning: process-tree inspection unavailable/);

  const killPid = t.mock.method(process, 'kill', () => {});
  const killGroup = t.mock.fn();
  await stopExecution(tracker.getRoot(), tracker.getKnown(), table, 0, killGroup);
  assert.equal(killPid.mock.callCount(), 0);
  assert.equal(killGroup.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), 1);
});

test('inspection is marked unavailable only when procfs and ps both fail', (t) => {
  const procFs = {
    readdirSync: () => ['42', 'self'],
    readFileSync() {
      throw fsError('EACCES');
    },
  };
  const warn = t.mock.method(process.stderr, 'write', () => true);
  assert.equal(isInspectionUnavailable(), false);
  assert.equal(processTable({ platform: 'linux', procFs, runner: () => ({ status: 1 }) }), null);
  assert.equal(isInspectionUnavailable(), true);
  assert.equal(warn.mock.callCount(), 1);
});

test(
  'Linux live /proc identity and worker cancel guard ignore +1s ps lstart drift',
  { skip: process.platform !== 'linux' },
  (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-linux-drift-'));
    const countFile = path.join(dir, 'ps-calls.txt');
    const shimPath = path.join(dir, 'ps');
    const prevPath = process.env.PATH || '';
    t.after(() => {
      process.env.PATH = prevPath;
      rmTree(dir);
    });
    fs.writeFileSync(
      shimPath,
      [
        `#!${process.execPath}`,
        "const fs = require('node:fs');",
        `const c = ${JSON.stringify(countFile)};`,
        "const n = (fs.existsSync(c) ? Number(fs.readFileSync(c, 'utf8')) : 0) + 1;",
        'fs.writeFileSync(c, String(n));',
        `const stamp = n === 1 ? 'Thu Jan  1 00:00:01 1970' : 'Thu Jan  1 00:00:02 1970';`,
        `process.stdout.write(\`${process.pid} ${process.ppid} ${process.pid} \${stamp}\\n\`);`,
      ].join('\n'),
      { mode: 0o755 }
    );
    process.env.PATH = `${dir}:${prevPath}`;

    const expected = parseLinuxProcStat(fs.readFileSync('/proc/self/stat', 'utf8'));
    const identity = processIdentity(process.pid);
    assert.ok(expected && identity, 'expected live /proc identity for current process');
    assert.match(identity.born, /^ticks:\d+$/);
    assert.equal(identity.born, expected.born);
    assert.equal(
      liveJobStatus({ status: 'running', pid: process.pid, worker_identity: identity }),
      'running'
    );
    const liveRow = processTable()?.find((row) => row.pid === process.pid);
    assert.equal(liveRow?.born, expected.born);

    const onAbort = t.mock.fn();
    const guard = wireWorkerCancelSignal(path.join(dir, 'worker.spec.json'), onAbort, {
      ownerPid: process.pid,
      ownerIdentity: identity,
      pollMs: 60_000,
    });
    t.after(() => guard.dispose());
    for (let i = 0; i < 21; i++) guard.checkCancel();
    assert.equal(guard.controller.signal.aborted, false);
    assert.equal(onAbort.mock.callCount(), 0);
    assert.equal(fs.existsSync(countFile), false, 'Linux /proc path must not invoke ps');
  }
);
