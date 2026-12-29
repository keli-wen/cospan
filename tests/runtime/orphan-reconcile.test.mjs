import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { readObservation } from '../../src/runtime/jobs/diagnostics.mjs';
import {
  finishJob,
  liveJobOutcome,
  liveJobStatus,
  recordedJobStatus,
  STARTUP_GRACE_MS,
  TEARDOWN_BUFFER_MS,
  workerAlive,
  workerIdentitySnapshot,
  workspaceStateDir,
} from '../../src/runtime/jobs/store.mjs';
import { requestSafeJobCancellation } from '../../src/runtime/jobs/tree.mjs';
import { buildJobArtifactPaths } from '../../src/runtime/jobs/worker-shared.mjs';
import { startSidecarServer } from '../../src/hosts/sidebar/sidecar-server.mjs';
import { deleteBoardJob, listWorkspaceBoard } from '../../src/hosts/sidebar/state.mjs';
import { listGlobalRepos } from '../../src/hosts/sidebar/global-index.mjs';
import { runCospanInHome, seedTrajectory, withTempWorkspace } from '../helpers/sidebar.mjs';
import { spawnTracked, WIN_ONLY } from '../helpers/windows.mjs';

const iso = (ms) => new Date(ms).toISOString();

function seedJob(repo, id, fields = {}) {
  return {
    id,
    target: 'codex',
    cwd: repo,
    status: 'running',
    pid: process.pid,
    worker_identity: null,
    started_at: iso(Date.now() - STARTUP_GRACE_MS - 5_000),
    ...buildJobArtifactPaths(path.join(workspaceStateDir(repo), 'jobs'), id),
    ...fields,
  };
}

test('orphan startup stops the status, observation, and board clocks', (t) =>
  withTempWorkspace(({ repo, home }) => {
    const empty = seedJob(repo, 'empty', { pid: null });
    const missing = seedJob(repo, 'missing', { pid: null });
    fs.writeFileSync(empty.log_file, '');
    seedTrajectory(repo, [empty, missing]);

    const read = (id) => runCospanInHome(['observe', id], { cwd: repo, home });
    const cli = read(empty.id);
    assert.equal(cli.code, 3, cli.stderr);
    assert.ok(Buffer.byteLength(cli.stdout.trim()) <= 8192);
    const observed = JSON.parse(cli.stdout);
    assert.equal(observed.status, 'error');
    assert.equal(observed.reason, 'worker_startup_failed');
    assert.match(observed.summary, /did not publish startup/);
    assert.equal(observed.elapsed_seconds, STARTUP_GRACE_MS / 1000);

    for (const job of [empty, missing]) {
      assert.equal(workerAlive(job), false);
      assert.equal(recordedJobStatus(job), 'error');
      assert.equal(readObservation(job).elapsed_seconds, observed.elapsed_seconds);
    }
    assert.equal(listGlobalRepos([repo]).repos[0].running, 0);
    const before = listWorkspaceBoard(repo).jobs;
    const later = Date.now() + 60_000;
    t.mock.method(Date, 'now', () => later);
    const after = listWorkspaceBoard(repo).jobs;
    for (const job of after) {
      assert.equal(job.status, 'error');
      assert.equal(job.reason, 'worker_startup_failed');
      assert.equal(job.elapsed_ms, STARTUP_GRACE_MS);
    }
    assert.deepEqual(after, before);
    assert.equal(readObservation(empty).elapsed_seconds, observed.elapsed_seconds);
  }));

test('startup grace and any nonempty activity protect a booting worker', () =>
  withTempWorkspace(({ repo }) => {
    const cold = seedJob(repo, 'cold', { started_at: iso(Date.now() - 12_000) });
    assert.equal(liveJobStatus(cold), 'running');
    assert.equal(workerAlive(cold), true);
    for (const file of ['log_file', 'progress_file', 'events_file']) {
      const active = seedJob(repo, file);
      fs.writeFileSync(active[file], 'activity');
      assert.equal(liveJobStatus(active), 'running');
      assert.equal(workerAlive(active), true);
    }
  }));

test('recorded deadline takes priority; fallback and teardown grace bound stalled jobs', () =>
  withTempWorkspace(({ repo }) => {
    const now = Date.now();
    const base = {
      started_at: iso(now - TEARDOWN_BUFFER_MS - 20_000),
      worker_started_at: iso(now - TEARDOWN_BUFFER_MS - 19_000),
      timeout: '10s',
    };
    const fallback = seedJob(repo, 'fallback', { ...base, target: 'flow', pid: null });
    const expired = seedJob(repo, 'expired', {
      ...base,
      timeout: '10m',
      hard_deadline_at: iso(now - TEARDOWN_BUFFER_MS - 5_000),
    });
    const teardown = seedJob(repo, 'teardown', {
      ...base,
      hard_deadline_at: iso(now - TEARDOWN_BUFFER_MS + 10_000),
    });
    for (const job of [fallback, expired]) {
      const outcome = liveJobOutcome(job);
      assert.equal(outcome.status, 'error');
      assert.equal(outcome.reason, 'worker_deadline_exceeded');
    }
    assert.equal(liveJobOutcome(fallback).finished_at, iso(now - 10_000));
    assert.equal(workerAlive(fallback), false);
    assert.equal(workerAlive(expired), true);
    assert.equal(liveJobStatus(teardown), 'running');
    assert.equal(workerAlive(teardown), true);

    const finished = { status: 'done', finished_at: iso(now) };
    fs.writeFileSync(expired.result_file + '.status.json', JSON.stringify(finished));
    assert.equal(liveJobStatus(expired), 'done');
    assert.equal(workerAlive(expired), true, 'a reporting worker can still be exiting');
    seedTrajectory(repo, [{ ...expired, status: 'done' }]);
    assert.equal(listWorkspaceBoard(repo).jobs[0].finished_at, finished.finished_at);
  }));

test('CLI cancel persists orphan errors and removes cancellation markers', () =>
  withTempWorkspace(({ repo, home }) => {
    const jobs = [
      seedJob(repo, 'startup', { pid: null }),
      seedJob(repo, 'overdue', {
        pid: null,
        worker_started_at: iso(Date.now() - TEARDOWN_BUFFER_MS - 10_000),
        hard_deadline_at: iso(Date.now() - TEARDOWN_BUFFER_MS - 5_000),
      }),
    ];
    for (const job of jobs) {
      job.cancel_requested_at = job.started_at;
      fs.writeFileSync(job.spec_file, '{}');
      fs.writeFileSync(job.spec_file + '.cancel', job.cancel_requested_at);
    }
    const state = seedTrajectory(repo, jobs);
    for (const job of jobs) {
      const canceled = runCospanInHome(['cancel', job.id], { cwd: repo, home });
      assert.equal(canceled.code, 0, canceled.stderr);
      assert.match(canceled.stdout, /status: error/);
      assert.equal(fs.existsSync(job.spec_file + '.cancel'), false);
      assert.equal(finishJob(job.id, 'late report', { status: 'done' }, repo), null);
      assert.equal(fs.existsSync(job.result_file), false);
    }
    const records = JSON.parse(fs.readFileSync(state, 'utf8')).jobs;
    assert.deepEqual(
      records.map(({ reason }) => reason),
      ['worker_startup_failed', 'worker_deadline_exceeded']
    );
    assert.ok(records.every((j) => j.status === 'error' && !('cancel_requested_at' in j)));
    assert.ok(records.every((j) => Number.isFinite(Date.parse(j.finished_at))));
    assert.ok(deleteBoardJob(repo, 'overdue').ok);
  }));

function mockWindowsProcessProbe(t, pid, run) {
  const kill = process.kill;
  const spawnSync = childProcess.spawnSync;
  t.mock.method(process, 'kill', (id, signal) => {
    if (id !== pid) return kill(id, signal);
    assert.equal(signal, 0);
    throw Object.assign(new Error('access denied'), { code: 'EPERM' });
  });
  t.mock.method(childProcess, 'spawnSync', (cmd, ...args) => {
    if (cmd === 'powershell' || cmd === 'wmic') return run(cmd);
    return spawnSync(cmd, ...args);
  });
  syncBuiltinESMExports();
}

test('Windows EPERM reconciles only when a usable process table confirms absence', WIN_ONLY, (t) =>
  withTempWorkspace(({ repo }) => {
    const pid = 123456;
    let now = Date.now();
    let stdout = 'ProcessId ParentProcessId CreationDate\r\n4 0\r\n';
    let queries = 0;
    t.mock.method(Date, 'now', () => now);
    mockWindowsProcessProbe(t, pid, (cmd) => {
      queries++;
      return cmd === 'powershell' ? { status: 0, stdout } : { status: 1 };
    });
    try {
      const recent = seedJob(repo, 'recent', { pid, started_at: iso(now - 100) });
      assert.equal(workerAlive(recent), true, 'even a fresh table may miss a newly created worker');
      const bare = seedJob(repo, 'bare', { pid, started_at: iso(now - 1000) });
      const invalidStart = { ...bare, id: 'invalid-start', started_at: 'invalid' };
      const identified = {
        ...bare,
        id: 'identified',
        worker_identity: { pid, born: iso(now - 1000) },
        worker_started_at: bare.started_at,
      };
      for (const job of [bare, identified]) {
        assert.equal(workerAlive(job), false);
        assert.equal(recordedJobStatus(job), 'error');
        assert.equal(liveJobOutcome(job).reason, 'worker_pid_missing');
      }
      assert.equal(queries, 1);
      const lookup = workerIdentitySnapshot();
      assert.equal(lookup(pid, { startedAt: Date.parse(bare.started_at) }), undefined);
      assert.equal(lookup(pid, { startedAt: NaN }), null);
      seedTrajectory(repo, [invalidStart]);
      assert.equal(deleteBoardJob(repo, invalidStart.id).status, 'running');
      const inspected = queries;
      assert.equal(
        liveJobStatus({ ...bare, started_at: iso(now + 10) }),
        'running',
        'a pre-launch snapshot cannot establish absence'
      );

      now += 3000;
      stdout = 'ProcessId ParentProcessId CreationDate\r\n';
      for (const job of [bare, identified]) {
        assert.equal(workerAlive(job), true);
        assert.equal(liveJobStatus(job), 'running');
      }
      assert.equal(queries, inspected + 2, 'unavailable snapshots are cached too');
      now += 3000;
      stdout = `${pid} 1 ${identified.worker_identity.born}\r\n`;
      assert.equal(workerAlive(identified), true);
      assert.equal(liveJobStatus(bare), 'running');

      now += 3000;
      stdout = '4 0\r\n';
      fs.writeFileSync(bare.spec_file + '.cancel', bare.started_at);
      const state = seedTrajectory(repo, [{ ...bare, cancel_requested_at: bare.started_at }]);
      const canceled = requestSafeJobCancellation(bare.id, repo);
      assert.equal(canceled.status, 'error');
      assert.equal(canceled.changed, false);
      assert.equal(canceled.job.reason, 'worker_pid_missing');
      assert.equal(fs.existsSync(bare.spec_file + '.cancel'), false);
      assert.equal(
        'cancel_requested_at' in JSON.parse(fs.readFileSync(state, 'utf8')).jobs[0],
        false
      );
      seedTrajectory(repo, [identified]);
      assert.deepEqual(deleteBoardJob(repo, identified.id).deleted_ids, [identified.id]);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  })
);

test('sidecar delete removes startup orphans and protects a cold worker', () =>
  withTempWorkspace(async ({ repo }) => {
    const orphan = seedJob(repo, 'orphan', { pid: null });
    const liveOrphan = seedJob(repo, 'live-orphan');
    const cold = seedJob(repo, 'cold', { started_at: iso(Date.now()) });
    fs.writeFileSync(orphan.spec_file, '{}');
    fs.writeFileSync(orphan.spec_file + '.cancel', orphan.started_at);
    const state = seedTrajectory(repo, [orphan, liveOrphan, cold]);
    const sidecar = await startSidecarServer({ token: 'test-token', quiet: true });
    const remove = (id) =>
      fetch(`${sidecar.url}/api/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'test-token' },
        body: JSON.stringify({ id, workspace: repo }),
      });
    try {
      const blocked = await remove(cold.id);
      assert.equal(blocked.status, 409, await blocked.text());
      const liveBlocked = await remove(liveOrphan.id);
      assert.equal(liveBlocked.status, 409, await liveBlocked.text());
      const deleted = await remove(orphan.id);
      assert.equal(deleted.status, 200);
      assert.deepEqual((await deleted.json()).deleted_ids, [orphan.id]);
      assert.equal(fs.existsSync(orphan.spec_file), false);
      assert.equal(fs.existsSync(orphan.spec_file + '.cancel'), false);
      assert.deepEqual(
        JSON.parse(fs.readFileSync(state, 'utf8')).jobs.map((j) => j.id),
        [liveOrphan.id, cold.id]
      );
    } finally {
      await sidecar.close();
    }
  }));

test('deletion protects a worker that publishes startup before the locked recheck', (t) =>
  withTempWorkspace(({ repo }) => {
    const orphan = seedJob(repo, 'late-start', { pid: null });
    fs.writeFileSync(orphan.spec_file, '{}');
    const stateFile = seedTrajectory(repo, [orphan]);
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (path.basename(to) === 'state.lock') {
        const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        state.jobs[0].pid = process.pid;
        state.jobs[0].worker_started_at = iso(Date.now());
        fs.writeFileSync(stateFile, JSON.stringify(state));
      }
      return rename(from, to);
    });
    assert.equal(deleteBoardJob(repo, orphan.id).status, 'running');
    assert.equal(fs.existsSync(orphan.spec_file), true);
  }));

test('time-reconciled live workers can be canceled and cannot be deleted', () =>
  withTempWorkspace(({ repo }) => {
    const now = Date.now();
    const jobs = [
      seedJob(repo, 'live-startup'),
      seedJob(repo, 'live-expired', {
        started_at: iso(now - TEARDOWN_BUFFER_MS - 10_000),
        worker_started_at: iso(now - TEARDOWN_BUFFER_MS - 9_000),
        hard_deadline_at: iso(now - TEARDOWN_BUFFER_MS - 1000),
      }),
    ];
    const state = seedTrajectory(repo, jobs);
    for (const [index, job] of jobs.entries()) {
      assert.equal(
        liveJobOutcome(job).reason,
        ['worker_startup_failed', 'worker_deadline_exceeded'][index]
      );
      assert.equal(workerAlive(job), true);
      const cancel = requestSafeJobCancellation(job.id, repo);
      assert.equal(cancel.changed, true);
      const stored = JSON.parse(fs.readFileSync(state, 'utf8')).jobs[index];
      assert.equal(stored.status, 'running');
      assert.equal(fs.readFileSync(job.spec_file + '.cancel', 'utf8'), stored.cancel_requested_at);
      assert.equal(deleteBoardJob(repo, job.id).status, 'running');
    }
  }));

test('batch wait explains reconciled jobs in partial summaries and exits 3 when settled', () =>
  withTempWorkspace(({ repo, home }) => {
    const orphan = seedJob(repo, 'orphan', { pid: null });
    const active = seedJob(repo, 'other', { started_at: iso(Date.now()) });
    fs.writeFileSync(active.result_file, 'second report\n');
    seedTrajectory(repo, [orphan, active]);
    const wait = () =>
      runCospanInHome(['wait', orphan.id, active.id, '--timeout', '0ms'], { cwd: repo, home });
    const pending = wait();
    assert.equal(pending.code, 2, pending.stderr);
    assert.ok(Buffer.byteLength(pending.stdout) <= 8192);
    const [job] = JSON.parse(pending.stdout).jobs;
    assert.equal(job.status, 'error');
    assert.equal(job.reason, 'worker_startup_failed');
    assert.match(job.error, /did not publish startup/);
    assert.equal(job.finished_at, iso(Date.parse(orphan.started_at) + STARTUP_GRACE_MS));
    assert.equal(job.elapsed_seconds, STARTUP_GRACE_MS / 1000);
    assert.equal(fs.existsSync(orphan.result_file + '.status.json'), false);

    seedTrajectory(repo, [orphan, { ...active, status: 'done' }]);
    const settled = wait();
    assert.equal(settled.code, 3, settled.stderr);
    assert.match(settled.stdout, /"reason": "worker_startup_failed"/);
    assert.match(settled.stdout, /second report/);
  }));

test('an explicit observation status is retained and invalid timestamps are bounded', () => {
  const job = {
    id: 'observed',
    status: 'running',
    started_at: 'invalid',
    pid: null,
  };
  assert.equal(readObservation(job, 'error').status, 'error');
  assert.equal(readObservation(job, 'error').elapsed_seconds, 0);
});

test('CLI cancel waits for an overdue live worker to consume its cancellation marker', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const job = seedJob(repo, 'overdue-live');
    const script = [
      'const fs = require("node:fs");',
      'setInterval(() => { if (fs.existsSync(process.argv[1])) process.exit(0); }, 20);',
      'console.log("ready");',
    ].join('\n');
    const { child, waitForStdout, exited } = spawnTracked(
      process.execPath,
      ['-e', script, job.spec_file + '.cancel'],
      { windowsHide: true }
    );
    try {
      await waitForStdout('ready');
      const state = seedTrajectory(repo, [{ ...job, pid: child.pid }]);
      const cancel = runCospanInHome(['cancel', job.id], { cwd: repo, home });
      assert.equal(cancel.code, 0, cancel.stderr);
      assert.equal((await exited).code, 0);
      const [stored] = JSON.parse(fs.readFileSync(state, 'utf8')).jobs;
      assert.equal(stored.status, 'error');
      assert.equal(stored.reason, 'worker_startup_failed');
      assert.equal('cancel_requested_at' in stored, false);
      assert.equal(fs.existsSync(job.spec_file + '.cancel'), false);
    } finally {
      child.kill();
      await exited;
    }
  }));
