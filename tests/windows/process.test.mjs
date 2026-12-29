import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { cancelFlowDescendants } from '../../src/runtime/jobs/tree.mjs';
import { seedTrajectory, withTempWorkspace } from '../helpers/sidebar.mjs';
import { repoRoot, workerPidReused } from '../../src/runtime/jobs/store.mjs';
import {
  bornAfterParent,
  compareProcessIdentity,
  parseBorn,
  parseWindowsProcessTable,
  processIdentity,
  processTable,
  signalGroup,
  stopExecution,
  tree,
  windowsProcessTable,
} from '../../src/runtime/jobs/process-tree.mjs';
import { SRC_DIR } from '../helpers/paths.mjs';
import { rmTree, RM_OPTS } from '../helpers/windows.mjs';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function listMjsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listMjsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full);
  }
  return out.sort();
}

async function waitForIdentity(pid, maxTries = 30) {
  for (let i = 0; i < maxTries; i++) {
    const id = processIdentity(pid);
    if (id) return id;
    await pause(100);
  }
  return null;
}

async function waitForRootAndChild(rootPid, maxTries = 30) {
  let rootIdentity = null;
  let child = null;
  for (let i = 0; i < maxTries && !(rootIdentity && child); i++) {
    const rows = processTable();
    rootIdentity ||= rows?.find((row) => row.pid === rootPid) || null;
    child = rows?.find((row) => row.parent === rootPid) || null;
    if (!(rootIdentity && child)) await pause(100);
  }
  return { rootIdentity, child };
}

test('every spawn and spawnSync call in src/**/*.mjs passes windowsHide: true', () => {
  const files = listMjsFiles(SRC_DIR);
  assert.ok(files.length > 0, 'src directory should contain .mjs files');
  let checkedCalls = 0;

  for (const file of files) {
    const rel = path.relative(SRC_DIR, file);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(?:import\b|\/\/|\*)/.test(line)) continue;
      if (!/\b(spawnSync|spawn)\s*\(/.test(line)) continue;
      checkedCalls += 1;
      const block = lines.slice(i, Math.min(lines.length, i + 15)).join('\n');
      assert.match(
        block,
        /windowsHide:\s*true/,
        `Expected windowsHide: true for spawn call in src/${rel}:${i + 1}:\n${block}`
      );
    }
  }
  assert.ok(checkedCalls >= 10, `expected at least 10 spawn calls in src/, found ${checkedCalls}`);
});

test('rmTree retries a Windows lock until the directory is removed', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-rmtree-'));
  const remove = fs.rmSync;
  const sleep = t.mock.method(Atomics, 'wait', () => {});
  let attempts = 0;
  t.mock.method(fs, 'rmSync', (target, opts) => {
    if (++attempts <= 2) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    remove(target, opts);
  });
  try {
    rmTree(dir, 'win32');
    assert.equal(fs.existsSync(dir), false);
    assert.equal(attempts, 3);
    const delays = sleep.mock.calls.map((call) => call.arguments[3]);
    assert.deepEqual(delays, [RM_OPTS.retryDelay, 2 * RM_OPTS.retryDelay]);
  } finally {
    t.mock.restoreAll();
    rmTree(dir);
  }
});

test('rmTree tolerates only exhausted Windows locks below the temp directory', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-rmtree-'));
  const tmp = path.join(root, 'tmp');
  const sibling = path.join(root, 'tmp-sibling');
  const inside = path.join(tmp, 'repo');
  try {
    fs.mkdirSync(tmp);
    fs.mkdirSync(sibling);
    fs.symlinkSync(sibling, path.join(tmp, 'linked'), 'junction');
    fs.symlinkSync(tmp, path.join(root, 'alias'), 'junction');
    t.mock.method(os, 'tmpdir', () => tmp);
    const sleep = t.mock.method(Atomics, 'wait', () => {});
    let failure;
    t.mock.method(fs, 'rmSync', () => {
      throw failure;
    });
    for (const code of ['EBUSY', 'EPERM', 'ENOTEMPTY']) {
      failure = Object.assign(new Error(code), { code });
      sleep.mock.resetCalls();
      rmTree(inside, 'win32');
      assert.equal(sleep.mock.callCount(), RM_OPTS.maxRetries);
    }
    const sameError = (err) => err === failure;
    const aliases = [path.join(tmp, 'linked', 'repo'), path.join(root, 'alias', 'repo')];
    for (const dir of [tmp, root, sibling, ...aliases]) {
      assert.throws(() => rmTree(dir, 'win32'), sameError);
    }
    assert.throws(() => rmTree(inside, 'darwin'), sameError);
    failure = Object.assign(new Error('I/O error'), { code: 'EIO' });
    sleep.mock.resetCalls();
    assert.throws(() => rmTree(inside, 'win32'), sameError);
    assert.equal(sleep.mock.callCount(), 0);
  } finally {
    t.mock.restoreAll();
    rmTree(root);
  }
});

test('repoRoot() memoizes and normalizes paths without re-spawning git rev-parse', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-memo-root-'));
  const sub1 = path.join(repo, 'nested', 'dir1');
  const sub2 = path.join(repo, 'nested', 'dir2');
  try {
    const init = spawnSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });
    assert.equal(init.status, 0, init.stderr?.toString());
    fs.mkdirSync(sub1, { recursive: true });
    fs.mkdirSync(sub2, { recursive: true });

    const first = repoRoot(sub1);
    assert.equal(first, path.normalize(first), 'repoRoot should return a normalized path');
    assert.equal(fs.realpathSync.native(first), fs.realpathSync.native(repo));
    assert.notEqual(first, path.resolve(sub1));

    // Disable .git so any uncached git rev-parse falls back to path.resolve(dir).
    fs.renameSync(path.join(repo, '.git'), path.join(repo, '.git-disabled'));

    const cached = repoRoot(sub1);
    assert.equal(cached, first, 'repeated repoRoot(sub1) must return memoized result');

    const uncached = repoRoot(sub2);
    assert.equal(
      uncached,
      path.resolve(sub2),
      'uncached subdir must observe disabled .git, proving sub1 hit the memo cache'
    );
  } finally {
    rmTree(repo);
  }
});

test('parseWindowsProcessTable: parses PowerShell ISO-8601, locale, and wmic outputs', () => {
  const isoSample = `
ProcessId ParentProcessId CreationDate
--------- --------------- ------------
        0               0
        4               0 2026-09-13T11:00:00.0000000+00:00
     3616            2468 2026-09-13T11:33:32.5460000+00:00
`;
  assert.deepEqual(parseWindowsProcessTable(isoSample), [
    { pid: 0, parent: 0, group: 0, born: 'unknown' },
    { pid: 4, parent: 0, group: 4, born: '2026-09-13T11:00:00.0000000+00:00' },
    { pid: 3616, parent: 2468, group: 3616, born: '2026-09-13T11:33:32.5460000+00:00' },
  ]);

  const localeSample = `
ProcessId ParentProcessId CreationDate
--------- --------------- ------------
        4               0 9/12/2026 1:00:00 PM
     1234               4 9/12/2026 1:05:00 PM
`;
  assert.deepEqual(parseWindowsProcessTable(localeSample), [
    { pid: 4, parent: 0, group: 4, born: '9/12/2026 1:00:00 PM' },
    { pid: 1234, parent: 4, group: 1234, born: '9/12/2026 1:05:00 PM' },
  ]);

  const wmicSample = `
CreationDate               ParentProcessId  ProcessId
20260912130500.000000+000  4                1234
20260912130501.000000+000  1234             5678
`;
  assert.deepEqual(parseWindowsProcessTable(wmicSample), [
    { pid: 1234, parent: 4, group: 1234, born: '20260912130500.000000+000' },
    { pid: 5678, parent: 1234, group: 5678, born: '20260912130501.000000+000' },
  ]);

  assert.deepEqual(parseWindowsProcessTable(''), []);
  assert.deepEqual(parseWindowsProcessTable(null), []);
  assert.deepEqual(parseWindowsProcessTable('random header\nno numbers here'), []);
});

test('windowsProcessTable: requests 100ns ISO-8601 via PowerShell and falls back to wmic', () => {
  const calls = [];
  const fakeRunner = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (cmd === 'powershell') {
      return { status: 1, error: new Error('command not found'), stdout: '' };
    }
    if (cmd === 'wmic') {
      return {
        status: 0,
        stdout:
          'CreationDate               ParentProcessId  ProcessId\n' +
          '20260912130500.000000+000  4                1234\n',
      };
    }
    return { status: 1, stdout: '' };
  };

  const rows = windowsProcessTable(fakeRunner);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].cmd, 'powershell');
  assert.ok(calls[0].args.includes('-NoLogo'));
  assert.match(calls[0].args.at(-1), /Get-CimInstance Win32_Process/);
  assert.match(calls[0].args.at(-1), /CreationDate\.ToString\('o'\)/);
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[1].cmd, 'wmic');
  assert.equal(calls[1].opts.windowsHide, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pid, 1234);

  const failingRunner = () => ({ status: 1, stdout: '', error: new Error('failed') });
  assert.equal(windowsProcessTable(failingRunner), null);
});

test('PID reuse requires a distinct Windows creation time, even across WMIC fallback', (t) => {
  const pid = 1234;
  t.mock.method(process, 'kill', () => true);
  const born = '2026-09-12T21:05:00.0000000+08:00';
  const job = { pid, worker_identity: { pid, born } };
  const check = (stdout) =>
    workerPidReused(job, (id) =>
      processIdentity(id, { platform: 'win32', runner: () => ({ status: 0, stdout }) })
    );
  const header = 'CreationDate ParentProcessId ProcessId\r\n';
  assert.equal(check(header + '20260912130500.000000+000 4 1234'), false);
  assert.equal(check(header + '20260912130500.000001+000 4 1234'), true);
  assert.equal(check('1234 4 2026-09-12T21:05:00.0000001+08:00'), true);
  assert.equal(check('1234 4'), false);
  assert.equal(check('1234 4 2026-09-12T21:05:00...'), false);
  assert.equal(check('1234 4 2026-09-12'), false);
  assert.equal(check('1234 4 2026-02-31T21:05:00Z'), false);
  assert.equal(check(header + '20261312130500.000000+000 4 1234'), false);
  assert.equal(check(header + '**************.******+*** 4 1234'), false);
  const invalid = { pid, born: '2026年9月12日 21:05:00' };
  assert.equal(compareProcessIdentity(job.worker_identity, invalid), 'unverified');
  assert.equal(compareProcessIdentity(invalid, invalid), 'unverified');
  assert.equal(check('4321 4 2026-09-13T00:00:00Z'), false);
});

test('signalGroup: win32 calls taskkill /PID /F (no /T) + fallback; POSIX signals -pid', () => {
  const calls = [];
  signalGroup(
    4321,
    'SIGTERM',
    (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { status: 0 };
    },
    'win32'
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'taskkill');
  assert.deepEqual(calls[0].args, ['/PID', '4321', '/F']);
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.stdio, 'ignore');

  const origKill = process.kill;
  let fallbackPid = null;
  process.kill = (pid) => {
    fallbackPid = pid;
  };
  try {
    signalGroup(4321, 'SIGTERM', () => ({ status: 1 }), 'win32');
    assert.equal(fallbackPid, 4321);
  } finally {
    process.kill = origKill;
  }

  let posixTarget = null;
  let posixSignal = null;
  process.kill = (pid, sig) => {
    posixTarget = pid;
    posixSignal = sig;
  };
  try {
    signalGroup(4321, 'SIGTERM', spawnSync, 'darwin');
    assert.equal(posixTarget, -4321);
    assert.equal(posixSignal, 'SIGTERM');
  } finally {
    process.kill = origKill;
  }
});

test('parseBorn & bornAfterParent: orders ISO-8601, WMIC, and legacy stamps on 100ns scale', () => {
  const utc = parseBorn('2026-09-13T11:33:32.5460000+00:00');
  assert.equal(utc, 17892992125460000n);
  assert.equal(parseBorn('2026-09-13T19:33:32.5460000+08:00'), utc);
  assert.equal(parseBorn('2026-09-13T11:33:32.5460000Z'), utc);
  assert.equal(parseBorn('2026-09-13T11:33:32.5460001+00:00'), utc + 1n);
  assert.equal(parseBorn('20260913113332.546000+000'), utc);
  assert.equal(parseBorn('20260913193332.546000+480'), utc);
  assert.equal(
    parseBorn('9/13/2026 11:33:32 AM'),
    BigInt(Date.parse('9/13/2026 11:33:32 AM')) * 10_000n
  );
  assert.equal(parseBorn('unknown'), null);
  assert.equal(parseBorn(''), null);
  assert.equal(parseBorn(undefined), null);

  assert.equal(
    bornAfterParent({ born: 'unknown' }, { born: '2026-09-13T11:33:32.5460000+00:00' }),
    true
  );
  assert.equal(
    bornAfterParent({ born: '2026-09-13T11:33:32.5460000+00:00' }, { born: 'unknown' }),
    true
  );
  assert.equal(
    bornAfterParent(
      { born: '2026-09-13T11:33:33.9999999+00:00' },
      { born: '2026-09-13T11:33:34.0000000+00:00' }
    ),
    false
  );
});

test('tree: prunes an orphan born before its reused parent PID while keeping real children', () => {
  const root = { pid: 100, parent: 1, group: 100, born: '2026-09-13T11:33:34.0000000+00:00' };
  const orphan = { pid: 200, parent: 100, group: 200, born: '2026-09-13T11:33:33.9999999+00:00' };
  const orphanChild = {
    pid: 500,
    parent: 200,
    group: 500,
    born: '2026-09-13T11:33:36.0000000+00:00',
  };
  const child = { pid: 300, parent: 100, group: 300, born: '2026-09-13T11:33:34.0000000+00:00' };
  const grandChild = {
    pid: 400,
    parent: 300,
    group: 400,
    born: '2026-09-13T11:33:35.0000000+00:00',
  };
  const rows = [root, orphan, orphanChild, child, grandChild];

  assert.deepEqual(
    tree(100, rows).map((r) => r.pid),
    [300, 400]
  );
  assert.deepEqual(
    tree(
      100,
      rows.map((r) => ({ ...r, born: 'unknown' }))
    ).map((r) => r.pid),
    [200, 500, 300, 400]
  );
  assert.deepEqual(tree(999, [root, child]), []);
});

test(
  'stopExecution: real orphan behind a reused ParentProcessId survives root cleanup',
  { timeout: 60000 },
  async (t) => {
    const killSafe = (pid) => {
      if (!pid) return;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    };

    const orphan = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    orphan.unref();
    t.after(() => killSafe(orphan.pid));

    const orphanIdentity = await waitForIdentity(orphan.pid);
    assert.ok(orphanIdentity, 'orphan must be visible in the process table');

    // POSIX ps reports birth at second granularity; make the root strictly younger.
    await pause(1100);
    const rootScript =
      "require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], " +
      "{ stdio: 'ignore', windowsHide: true }); setInterval(() => {}, 1000);";
    const root = spawn(process.execPath, ['-e', rootScript], {
      stdio: 'ignore',
      windowsHide: true,
    });
    t.after(() => killSafe(root.pid));

    const { rootIdentity, child } = await waitForRootAndChild(root.pid);
    t.after(() => killSafe(child?.pid));
    assert.ok(rootIdentity && child, 'root and its real child must be visible in process table');
    assert.ok(bornAfterParent(child, rootIdentity), 'real child must be born after its parent');

    const staleLink = (rows) =>
      rows?.map((row) => (row.pid === orphan.pid ? { ...row, parent: root.pid } : row)) ?? null;
    const members = tree(root.pid, staleLink(processTable())).map((row) => row.pid);
    assert.ok(members.includes(child.pid), `real child ${child.pid} must be a descendant`);
    assert.ok(!members.includes(orphan.pid), `orphan ${orphan.pid} must not be a descendant`);

    await stopExecution(rootIdentity, [], () => staleLink(processTable()));
    for (let i = 0; i < 50 && (alive(root.pid) || alive(child.pid)); i++) await pause(100);
    assert.equal(alive(root.pid), false, 'root must be stopped');
    assert.equal(alive(child.pid), false, 'real child must be stopped');
    assert.equal(alive(orphan.pid), true, 'unrelated orphan must survive');
  }
);

test(
  'slow process tables are shared within polls and refreshed once per descendant scan',
  { skip: process.platform === 'linux' },
  (t) =>
    withTempWorkspace(({ repo }) => {
      const root = fs.realpathSync.native(repo);
      const pid = process.pid;
      const at = Date.UTC(2025, 1, 1);
      const started_at = new Date(at - 1000).toISOString();
      const worker_identity = { pid, born: '2000-01-01T00:00:00Z' };
      const job = { pid, status: 'running', flow_id: 'flow', worker_identity, started_at };
      const file = seedTrajectory(
        root,
        ['a', 'b'].map((id) => ({ ...job, id }))
      );
      let now = at;
      let calls = 0;
      t.mock.method(Date, 'now', () => now);
      const original = childProcess.spawnSync;
      t.mock.method(childProcess, 'spawnSync', (cmd, ...args) => {
        if (cmd !== 'ps' && cmd !== 'powershell') return original(cmd, ...args);
        calls++;
        now += 2100;
        const row = cmd === 'ps' ? pid + ' 1 1' : pid + ' 1';
        return { status: 0, stdout: row + ' 2025-01-01T00:00:00Z' };
      });
      syncBuiltinESMExports();
      try {
        assert.equal(workerPidReused(job), true);
        assert.equal(workerPidReused(job), true);
        assert.equal(calls, 1);
        assert.equal(
          workerPidReused({ ...job, worker_started_at: new Date(at).toISOString() }),
          false
        );
        assert.equal(workerPidReused({ ...job, worker_started_at: 'bad' }), true);
        assert.equal(calls, 1);
        const result = cancelFlowDescendants('flow', root);
        assert.deepEqual(result, { failed: [], canceled: [] });
        assert.equal(calls, 2);
        assert.ok(
          JSON.parse(fs.readFileSync(file)).jobs.every((j) => j.reason === 'worker_pid_reused')
        );
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      }
    })
);
