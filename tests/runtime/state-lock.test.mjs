import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { listWorkspaceBoard, readBoardJobDetail } from '../../src/hosts/sidebar/state.mjs';
import { requestSafeJobCancellation } from '../../src/runtime/jobs/tree.mjs';
import { cliCommandPrefix } from '../../src/runtime/targets/package-bin.mjs';
import { writeSettledJobResponse } from '../../src/runtime/jobs/diagnostics.mjs';
import {
  finishJob,
  liveJobStatus,
  loadState,
  updateState,
  updateTrajectoryState,
  workspaceStateDir,
} from '../../src/runtime/jobs/store.mjs';
import {
  fileExistsRetry,
  readTextRetry,
  replaceFile,
  withStateLock,
} from '../../src/runtime/jobs/state-lock.mjs';
import { buildSpawnCommand } from '../../src/runtime/targets/registry.mjs';
import { runCospanInHome, withTempWorkspace } from '../helpers/sidebar.mjs';
import { rmTree, writeNpmCmdShim } from '../helpers/windows.mjs';

test('job writes keep the newest 200 finished jobs by default', async () => {
  await withTempWorkspace(({ repo }) => {
    const jobs = Array.from({ length: 201 }, (_, i) => ({
      id: `done-${i}`,
      status: 'done',
      completed_seq: i + 1,
    }));
    updateState((s) => s.jobs.push(...jobs), repo);
    assert.deepEqual(loadState(repo).jobs, jobs.slice(1));
  });
});

test('unlimited history keeps artifacts until a successful write with a cap', async () => {
  await withTempWorkspace(({ repo, home }) => {
    const trajectory = workspaceStateDir(repo);
    const jobsDir = path.join(trajectory, 'jobs');
    const prefix = path.join(jobsDir, 'old-flow');
    const old = {
      id: 'old-flow',
      target: 'flow',
      status: 'done',
      started_at: '2026-01-02T00:00:00Z',
      finished_at: '2026-01-02T00:00:00Z',
      spec_file: `${prefix}.spec.json`,
      events_file: `${prefix}.events.ndjson`,
      progress_file: `${prefix}.progress.json`,
      result_file: `${prefix}.result.md`,
      log_file: `${prefix}.log`,
    };
    const artifacts = [
      old.spec_file,
      `${old.spec_file}.cancel`,
      old.events_file,
      old.progress_file,
      old.result_file,
      `${old.result_file}.status.json`,
      old.log_file,
      `${prefix}.trace.json`,
      `${prefix}-workers.roster.json`,
    ];
    const live = {
      id: 'live',
      status: 'running',
      pid: process.pid,
      started_at: old.started_at,
      spec_file: path.join(jobsDir, 'live.spec.json'),
    };
    const newer = Array.from({ length: 224 }, (_, i) => ({
      id: `done-${i}`,
      status: 'done',
      started_at: '2026-01-01T00:00:00Z',
      finished_at: new Date(Date.UTC(2026, 0, 3, 0, i)).toISOString(),
      result_file: path.join(jobsDir, `done-${i}.result.md`),
    }));
    const files = [live.spec_file, ...artifacts, ...newer.map((job) => job.result_file)];
    for (const file of files) fs.writeFileSync(file, path.basename(file));
    const jobs = [live, ...newer, old];

    const local = path.join(trajectory, 'config.json');
    fs.writeFileSync(path.join(home, 'config.json'), '{"maxRetainedJobs":75}');
    fs.writeFileSync(local, '{"maxRetainedJobs":0}');
    updateState((s) => s.jobs.push(...jobs), repo);
    assert.deepEqual(loadState(repo).jobs, jobs);
    for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), path.basename(file));

    fs.writeFileSync(local, '{"maxRetainedJobs":50}');
    assert.deepEqual(loadState(repo).jobs, jobs, 'reads do not prune');
    assert.throws(() => {
      updateTrajectoryState(trajectory, (s) => {
        s.circular = s;
      });
    }, /circular structure/);
    assert.deepEqual(loadState(repo).jobs, jobs, 'failed writes retain the previous state');
    for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), path.basename(file));

    updateTrajectoryState(trajectory, () => {});
    const retained = newer.slice(-50);
    assert.deepEqual(loadState(repo).jobs, [live, ...retained]);
    for (const file of [live.spec_file, ...retained.map((job) => job.result_file)]) {
      assert.equal(fs.readFileSync(file, 'utf8'), path.basename(file));
    }
    for (const file of [...artifacts, ...newer.slice(0, -50).map((job) => job.result_file)]) {
      assert.equal(fs.existsSync(file), false, path.basename(file));
    }
  });
});

test('sidebar pages and CLI job reads can reach past the old 50-job cutoff', async () => {
  await withTempWorkspace(({ repo, home }) => {
    const jobs = Array.from({ length: 55 }, (_, i) => ({
      id: `job-${i}`,
      target: 'agy',
      status: 'done',
      cwd: repo,
      started_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    }));
    jobs[0].result_file = path.join(home, 'first.result.md');
    fs.writeFileSync(jobs[0].result_file, 'oldest result');
    updateState((s) => s.jobs.push(...jobs), repo);

    const firstPage = listWorkspaceBoard(repo, { limit: 8 });
    assert.equal(firstPage.jobs.length, 8);
    assert.equal(firstPage.remaining, 47);
    const lastPage = listWorkspaceBoard(repo, { offset: 54, limit: 8 });
    assert.deepEqual(
      lastPage.jobs.map((j) => j.id),
      ['job-0']
    );
    assert.equal(lastPage.remaining, 0);
    assert.equal(readBoardJobDetail(repo, 'job-0').result_text, 'oldest result');

    const listing = runCospanInHome(['status'], { cwd: repo, home });
    assert.equal(listing.code, 0, listing.stderr);
    assert.equal(listing.stdout.trim().split(/\r?\n/u).length, 21);
    const status = runCospanInHome(['status', 'job-0'], { cwd: repo, home });
    assert.equal(status.code, 0, status.stderr);
    assert.equal(JSON.parse(status.stdout).status, 'done');
    const observe = runCospanInHome(['observe', 'job-0', '--json'], { cwd: repo, home });
    assert.equal(observe.code, 0, observe.stderr);
    assert.equal(JSON.parse(observe.stdout).status, 'done');
    assert.ok(Buffer.byteLength(observe.stdout) <= 8192);
  });
});

test('buildSpawnCommand unwraps npm .cmd shims on all platforms and quotes native .cmd', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-shim-unit-'));
  try {
    const scriptsDir = path.join(root, 'scripts');
    fs.mkdirSync(scriptsDir, { recursive: true });
    const targetScript = path.join(scriptsDir, 'echo-argv.mjs');
    fs.writeFileSync(
      targetScript,
      'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n',
      'utf8'
    );
    const npmShim = writeNpmCmdShim(root, 'tool', 'scripts\\echo-argv.mjs');

    const unwrapped = buildSpawnCommand(npmShim, ['--flag', 'hello & %OS%\nline2']);
    assert.equal(unwrapped.cmd, process.execPath);
    assert.equal(unwrapped.args[0], targetScript);
    assert.deepEqual(unwrapped.args.slice(1), ['--flag', 'hello & %OS%\nline2']);
    assert.equal(unwrapped.windowsVerbatimArguments, false);

    // Executing unwrapped command works cross-platform without cmd.exe.
    const execRes = spawnSync(unwrapped.cmd, unwrapped.args, {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(execRes.status, 0, execRes.stderr);
    assert.deepEqual(JSON.parse(execRes.stdout), ['--flag', 'hello & %OS%\nline2']);

    // Non-Node batch wrapper falls back to cmd.exe with verbatim arguments on win32.
    const nativeBat = path.join(root, 'native tool.cmd');
    fs.writeFileSync(nativeBat, '@echo off\r\necho native %*\r\n', 'utf8');
    const wrapped = buildSpawnCommand(nativeBat, ['--check', 'a & %OS% "q"'], 'win32');
    assert.match(wrapped.cmd, /cmd(?:\.exe)?$/i);
    assert.equal(wrapped.windowsVerbatimArguments, true);
    assert.deepEqual(wrapped.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.ok(wrapped.args[3].includes('--check'));
    assert.ok(wrapped.args[3].includes('"^%"OS"^%"'));

    // Skill CLI path interpolation normalizes Windows backslashes to forward slashes.
    assert.equal(
      cliCommandPrefix('C:\\Users\\dev\\cospan\\bin\\cospan.mjs'),
      'node "C:/Users/dev/cospan/bin/cospan.mjs"'
    );
  } finally {
    rmTree(root);
  }
});

test(
  'buildSpawnCommand unwraps POSIX env-node shebangs for minimal-PATH execution',
  { skip: process.platform === 'win32' },
  (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-shebang-unit-'));
    t.after(() => rmTree(root));

    const shebang = '#!/usr/bin/env node';
    const envNodeFile = path.join(root, 'tool-direct');
    const splitEnvNode = path.join(root, 'tool-split');
    const shortShebang = path.join(root, 'tool-no-newline');
    const realEntry = path.join(root, 'tool.mjs');
    const symlinkEntry = path.join(root, 'tool');
    const nonExecutable = path.join(root, 'tool-non-executable');
    const bashScript = path.join(root, 'wrapper');
    const flaggedNode = path.join(root, 'flagged');
    const truncatedNode = path.join(root, 'truncated');
    const pinnedNode = path.join(root, 'tool-pinned-node');
    const fakeElf = path.join(root, 'native-bin');
    const fakeNodeDir = path.join(root, 'fake-bin');
    const fakeNode = path.join(fakeNodeDir, 'node');
    const script = `${shebang}\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n`;

    for (const [file, content] of [
      [envNodeFile, script],
      [splitEnvNode, '#!/usr/bin/env -S node\n'],
      [shortShebang, shebang],
      [realEntry, script],
      [bashScript, '#!/bin/bash\necho ok\n'],
      [flaggedNode, '#!/usr/bin/env -S node --no-warnings\n'],
      [truncatedNode, `${shebang.padEnd(256)}--no-warnings\n`],
      [pinnedNode, '#!/opt/node20/bin/node\n'],
      [fakeElf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01])],
    ]) {
      fs.writeFileSync(file, content, { mode: 0o755 });
    }
    fs.writeFileSync(nonExecutable, script, { mode: 0o644 });
    fs.symlinkSync(path.basename(realEntry), symlinkEntry);
    fs.mkdirSync(fakeNodeDir);
    fs.writeFileSync(fakeNode, '#!/bin/sh\nexit 0\n', { mode: 0o644 });

    const emptyEnv = { PATH: '' };
    const fakeNodeEnv = { PATH: fakeNodeDir };
    const args = ['exec', '--help'];
    const build = (binary, env = emptyEnv) =>
      buildSpawnCommand(binary, args, process.platform, env);
    for (const binary of [envNodeFile, splitEnvNode, shortShebang, symlinkEntry]) {
      assert.deepEqual(build(binary), {
        cmd: process.execPath,
        args: [binary, ...args],
        windowsVerbatimArguments: false,
      });
    }

    const unwrapped = build(symlinkEntry);
    const execRes = spawnSync(unwrapped.cmd, unwrapped.args, {
      env: emptyEnv,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(execRes.status, 0, execRes.stderr);
    assert.deepEqual(JSON.parse(execRes.stdout), args);

    assert.equal(build(envNodeFile, fakeNodeEnv).cmd, process.execPath);
    fs.chmodSync(fakeNode, 0o755);
    assert.deepEqual(build(envNodeFile, fakeNodeEnv), {
      cmd: envNodeFile,
      args,
      windowsVerbatimArguments: false,
    });

    for (const binary of [bashScript, flaggedNode, truncatedNode, pinnedNode, fakeElf, 'codex']) {
      assert.equal(build(binary).cmd, binary);
    }
    assert.equal(buildSpawnCommand(envNodeFile, args, 'win32', emptyEnv).cmd, envNodeFile);

    const open = t.mock.method(fs, 'openSync');
    const relative = `./${path.relative(process.cwd(), envNodeFile)}`;
    for (const binary of [relative, nonExecutable, fakeNodeDir]) {
      assert.equal(build(binary).cmd, binary);
    }
    assert.equal(open.mock.callCount(), 0);
  }
);

test('replaceFile, readTextRetry, and withStateLock recover from transient EBUSY/EPERM', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-retry-unit-'));
  const origRename = fs.renameSync;
  const origRead = fs.readFileSync;
  try {
    const targetFile = path.join(root, 'data.json');
    const tmpFile = path.join(root, 'data.json.tmp');
    fs.writeFileSync(tmpFile, '{"ok":true}\n', 'utf8');

    let renameFails = 2;
    fs.renameSync = (...args) => {
      if (renameFails-- > 0) {
        throw Object.assign(new Error('simulated transient EBUSY'), { code: 'EBUSY' });
      }
      return origRename(...args);
    };
    replaceFile(tmpFile, targetFile);
    assert.equal(renameFails, -1);

    let readFails = 2;
    fs.readFileSync = (...args) => {
      if (readFails-- > 0) {
        throw Object.assign(new Error('simulated transient EPERM'), { code: 'EPERM' });
      }
      return origRead(...args);
    };
    assert.equal(readTextRetry(targetFile), '{"ok":true}\n');
    assert.equal(readFails, -1);

    let lockFails = 2;
    fs.renameSync = (...args) => {
      if (lockFails-- > 0) {
        throw Object.assign(new Error('simulated lock EPERM'), { code: 'EPERM' });
      }
      return origRename(...args);
    };
    const lockDir = path.join(root, 'state.lock');
    const result = withStateLock(lockDir, () => 'acquired');
    assert.equal(result, 'acquired');
    assert.equal(fs.existsSync(lockDir), false);
  } finally {
    fs.renameSync = origRename;
    fs.readFileSync = origRead;
    rmTree(root);
  }
});

test('loadState/updateState fails on persistent EBUSY instead of wiping state.json', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-state-ebusy-'));
  const home = path.join(root, 'home');
  const workspace = path.join(root, 'ws');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const prevHome = process.env.COSPAN_HOME;
  const origRead = fs.readFileSync;
  process.env.COSPAN_HOME = home;

  try {
    updateState((s) => {
      s.jobs.push({ id: 'keep-job-001', target: 'agy', status: 'done' });
    }, workspace);
    const stateFile = path.join(workspaceStateDir(workspace), 'state.json');

    fs.readFileSync = (file, ...rest) => {
      if (file === stateFile) {
        throw Object.assign(new Error('simulated persistent EBUSY'), { code: 'EBUSY' });
      }
      return origRead(file, ...rest);
    };

    let mutatorRan = false;
    assert.throws(
      () =>
        updateState((s) => {
          mutatorRan = true;
          s.jobs.push({ id: 'should-not-run', target: 'agy', status: 'done' });
        }, workspace),
      (err) => err?.code === 'EBUSY'
    );
    assert.equal(mutatorRan, false);

    fs.readFileSync = origRead;
    const preserved = loadState(workspace);
    assert.deepEqual(
      preserved.jobs.map((j) => j.id),
      ['keep-job-001']
    );
  } finally {
    fs.readFileSync = origRead;
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    rmTree(root);
  }
});

test('requestSafeJobCancellation checks processIdentity outside state.lock', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-cancel-lock-'));
  const home = path.join(root, 'home');
  const workspace = path.join(root, 'ws');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const prevHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = home;

  try {
    const stateDir = workspaceStateDir(workspace);
    const lockDir = path.join(stateDir, 'state.lock');
    const specFile = path.join(stateDir, 'jobs', 'job-lock-1.spec.json');
    fs.writeFileSync(specFile, '{}\n', 'utf8');

    updateState((s) => {
      s.jobs.push({
        id: 'job-lock-1',
        target: 'agy',
        status: 'running',
        pid: process.pid,
        worker_identity: { pid: process.pid, born: 'ticks:10' },
        spec_file: specFile,
      });
    }, workspace);

    let sawLockOnMismatch = null;
    const mismatch = requestSafeJobCancellation('job-lock-1', workspace, {
      getProcessIdentity: (pid) => {
        sawLockOnMismatch = fs.existsSync(lockDir);
        return { pid, born: 'ticks:11' };
      },
    });
    assert.equal(sawLockOnMismatch, false, 'state.lock must NOT be held during processIdentity');
    assert.equal(mismatch.ok, true);
    assert.equal(mismatch.changed, false);
    assert.equal(mismatch.status, 'error');
    const [stale] = loadState(workspace).jobs;
    assert.equal(stale.status, 'error');
    assert.equal(stale.reason, 'worker_pid_reused');
    assert.ok(Number.isFinite(Date.parse(stale.finished_at)));
    assert.equal(stale.cancel_requested_at, undefined);
    assert.equal(fs.existsSync(`${specFile}.cancel`), false);
    const repeat = requestSafeJobCancellation(stale.id, workspace, {
      getProcessIdentity: (pid) => ({ pid, born: 'ticks:11' }),
    });
    assert.deepEqual(repeat.job, stale);

    updateState((s) => {
      s.jobs.push({
        id: 'job-lock-2',
        status: 'running',
        pid: process.pid,
        worker_identity: stale.worker_identity,
        spec_file: specFile,
      });
    }, workspace);

    let sawLockOnMatch = null;
    const matched = requestSafeJobCancellation('job-lock-2', workspace, {
      getProcessIdentity: (pid) => {
        sawLockOnMatch = fs.existsSync(lockDir);
        return { pid, born: 'ticks:10' };
      },
    });
    assert.equal(sawLockOnMatch, false, 'state.lock must NOT be held during processIdentity');
    assert.equal(matched.ok, true);
    assert.equal(matched.changed, true);
    assert.equal(fs.existsSync(`${specFile}.cancel`), true);
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    rmTree(root);
  }
});

test('fileExistsRetry retries transient EBUSY/EPERM/EACCES and returns false on ENOENT', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-exists-retry-'));
  const origStat = fs.statSync;
  try {
    const targetFile = path.join(root, 'result.md');
    fs.writeFileSync(targetFile, 'ok\n', 'utf8');

    const transientCodes = ['EBUSY', 'EPERM', 'EACCES'];
    let idx = 0;
    fs.statSync = (file, ...rest) => {
      if (file === targetFile && idx < transientCodes.length) {
        const code = transientCodes[idx++];
        throw Object.assign(new Error(`simulated transient ${code}`), { code });
      }
      return origStat(file, ...rest);
    };
    assert.equal(fileExistsRetry(targetFile), true);
    assert.equal(idx, 3);

    fs.statSync = origStat;
    assert.equal(fileExistsRetry(path.join(root, 'missing.md')), false);
    assert.equal(fileExistsRetry(path.join(targetFile, 'nested.md')), false);
    assert.equal(fileExistsRetry(null), false);
    assert.equal(fileExistsRetry(''), false);

    fs.statSync = (file, ...rest) => {
      if (file === targetFile) throw Object.assign(new Error('simulated EIO'), { code: 'EIO' });
      return origStat(file, ...rest);
    };
    assert.throws(
      () => fileExistsRetry(targetFile),
      (err) => err?.code === 'EIO'
    );
  } finally {
    fs.statSync = origStat;
    rmTree(root);
  }
});

test('writeSettledJobResponse delivers stored result under transient EBUSY/EACCES', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-settled-retry-'));
  const origRead = fs.readFileSync;
  const origExists = fs.existsSync;
  const origWrite = process.stdout.write;
  try {
    const resultFile = path.join(root, 'job.result.md');
    const logFile = path.join(root, 'job.log');
    fs.writeFileSync(resultFile, 'DELIVERED_BODY\n', 'utf8');
    fs.writeFileSync(logFile, 'ok\n', 'utf8');

    const job = {
      id: 'agy-261201074437-84477a',
      target: 'agy',
      readonly: false,
      status: 'done',
      started_at: '2026-12-01T07:44:37.000Z',
      finished_at: '2026-12-01T07:44:39.000Z',
      pid: process.pid,
      result_file: resultFile,
      log_file: logFile,
    };

    const failCodes = ['EBUSY', 'EACCES'];
    let readAttempts = 0;
    let existsCalledOnResult = false;
    fs.existsSync = (file, ...rest) => {
      if (file === resultFile) {
        existsCalledOnResult = true;
        return false;
      }
      return origExists(file, ...rest);
    };
    fs.readFileSync = (file, ...rest) => {
      if (file === resultFile) {
        readAttempts += 1;
        if (readAttempts <= failCodes.length) {
          const code = failCodes[readAttempts - 1];
          throw Object.assign(new Error(`simulated transient ${code}`), { code });
        }
      }
      return origRead(file, ...rest);
    };

    let captured = '';
    process.stdout.write = (chunk) => {
      captured += String(chunk);
      return true;
    };
    const trailing = writeSettledJobResponse(job, 'done');
    process.stdout.write = origWrite;

    assert.equal(trailing, true);
    assert.equal(existsCalledOnResult, false, 'writeSettledJobResponse must not call existsSync');
    assert.equal(readAttempts, 3, 'result_file should be read once after transient retries');
    assert.match(captured, /# Job agy-261201074437-84477a \(target=agy, writable, status=done\)/);
    assert.match(captured, /DELIVERED_BODY/);
    assert.doesNotMatch(captured, /no stored result/);

    // Genuine ENOENT still falls back cleanly to missing-result diagnostics.
    fs.readFileSync = origRead;
    fs.existsSync = origExists;
    const missingJob = { ...job, result_file: path.join(root, 'missing.result.md') };
    captured = '';
    process.stdout.write = (chunk) => {
      captured += String(chunk);
      return true;
    };
    writeSettledJobResponse(missingJob, 'done');
    process.stdout.write = origWrite;

    assert.match(captured, /finished with status done and no stored result/);
    assert.match(captured, /"result_exists": false/);
  } finally {
    process.stdout.write = origWrite;
    fs.readFileSync = origRead;
    fs.existsSync = origExists;
    rmTree(root);
  }
});

test('finishJob publishes terminal status only after the result is readable', (t) =>
  withTempWorkspace(({ repo }) => {
    const resultFile = path.join(workspaceStateDir(repo), 'jobs', 'completed.result.md');
    const job = { id: 'completed', status: 'running', pid: process.pid, result_file: resultFile };
    updateState((state) => state.jobs.push(job), repo);
    const rename = fs.renameSync;
    let resultRenames = 0;
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (to === resultFile) {
        assert.equal(liveJobStatus(job), 'running');
        if (++resultRenames === 1) {
          throw Object.assign(new Error('simulated transient EBUSY'), { code: 'EBUSY' });
        }
      }
      return rename(from, to);
    });
    finishJob(job.id, 'complete\n', { status: 'done' }, repo);
    assert.ok(resultRenames >= 2);
    assert.equal(liveJobStatus(job), 'done');
    assert.equal(fs.readFileSync(resultFile, 'utf8'), 'complete\n');
  }));

test('cancel rechecks the worker and terminal report after identity inspection', async () => {
  await withTempWorkspace(async ({ repo, home }) => {
    const pid = process.pid;
    const job = {
      id: 'racing',
      status: 'running',
      pid,
      worker_identity: { pid, born: 'ticks:1' },
      spec_file: path.join(home, 'job.spec.json'),
      result_file: path.join(home, 'job.md'),
    };
    updateState((s) => s.jobs.push(job), repo);
    const changed = requestSafeJobCancellation(job.id, repo, {
      getProcessIdentity() {
        updateState((s) => (s.jobs[0].worker_identity.born = 'ticks:2'), repo);
        return { pid, born: 'ticks:2' };
      },
    });
    assert.equal(changed.ok, false);
    assert.equal(loadState(repo).jobs[0].status, 'running');

    const finished = requestSafeJobCancellation(job.id, repo, {
      getProcessIdentity() {
        fs.writeFileSync(job.result_file + '.status.json', JSON.stringify({ status: 'done' }));
        return { pid, born: 'ticks:3' };
      },
    });
    assert.equal(finished.status, 'done');
    assert.equal(finished.changed, false);
    assert.equal(loadState(repo).jobs[0].reason, undefined);
    assert.equal(fs.existsSync(job.spec_file + '.cancel'), false);
  });
});

test('a confirmed PID mismatch survives process exit before lock acquisition', (t) =>
  withTempWorkspace(({ repo }) => {
    const pid = process.pid;
    const job = { id: 'stale', status: 'running', pid, worker_identity: { pid, born: 'ticks:1' } };
    updateState((s) => s.jobs.push(job), repo);
    const result = requestSafeJobCancellation(job.id, repo, {
      getProcessIdentity() {
        t.mock.method(process, 'kill', () => {
          throw Object.assign(new Error('process exited'), { code: 'ESRCH' });
        });
        return { pid, born: 'ticks:2' };
      },
    });
    assert.equal(result.status, 'error');
    assert.equal(loadState(repo).jobs[0].reason, 'worker_pid_reused');
  }));
