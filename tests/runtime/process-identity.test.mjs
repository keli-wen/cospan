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
import { createDescendantTracker } from '../../src/runtime/jobs/stream-worker.mjs';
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
  for (const code of ['ENOENT', 'EACCES', null]) {
    const fail = () => {
      throw fsError(code ?? 'ENOENT');
    };
    const procFs = {
      readdirSync: code === null ? () => [] : fail,
      readFileSync: fail,
      accessSync: fail,
    };
    const runner = t.mock.fn(() => ({ status: 0, stdout: ` 42 1 42 ${wallClock}\n` }));
    const options = { platform: 'linux', procFs, runner };
    const identity = { ...owner, born: wallClock };
    assert.deepEqual(processTable(options), [identity]);
    assert.deepEqual(processIdentity(42, options), identity);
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

test('inspection is marked unavailable only when procfs and ps both fail', (t) => {
  const procFs = {
    readdirSync() {
      throw fsError('ENOENT');
    },
  };
  const warn = t.mock.method(process.stderr, 'write', () => true);
  assert.equal(isInspectionUnavailable(), false);
  assert.equal(processTable({ platform: 'linux', procFs, runner: () => ({ status: 1 }) }), null);
  assert.equal(isInspectionUnavailable(), true);
  assert.equal(warn.mock.callCount(), 1);
});
