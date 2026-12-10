import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  codexHomeIdentity,
  normalizeCodexHomePath,
  resolveCodexHome,
  verifyCodexHome,
  verifyCodexStorage,
} from '../../src/runtime/targets/codex-home.mjs';
import {
  loadEffectiveConfig,
  trajectoryConfigFilePath,
  workspaceTrajectoryDir,
} from '../../src/runtime/targets/config.mjs';
import {
  admitCodexSession,
  changeCodexLedger,
  DAY_MS,
  fitsLedger,
  ledgerPath,
  promotedCodexClaim,
  readCodexLedger,
  settleCodexEntry,
  untrackCodexSession,
} from '../../src/runtime/jobs/codex-session-ledger.mjs';
import {
  acquireCodexLease,
  commitCodexDeletion,
  fenceCodexDeletion,
} from '../../src/runtime/jobs/codex-session-leases.mjs';
import { failureDelay, planCodexHome } from '../../src/runtime/jobs/codex-session-policy.mjs';
import { prepareWorkerCodexSession } from '../../src/runtime/jobs/codex-session-worker.mjs';
import {
  recoverStaleCodexClaims,
  releaseCodexClaim,
  reserveCodexSession,
} from '../../src/runtime/jobs/codex-session-claims.mjs';
import { deleteCodexSession } from '../../src/runtime/drivers/codex-session-delete.mjs';
import { runAutomaticCodexGc, scheduleCodexGc } from '../../src/runtime/jobs/codex-session-gc.mjs';
import { updateTrajectoryState } from '../../src/runtime/jobs/store.mjs';
import { resolveContinuationSourceJob } from '../../src/cli/continuation.mjs';
import { rmTree } from '../helpers/windows.mjs';

const POLICY = { enabled: true, maxIdleDays: 1, maxSessions: null, minIdleMinutes: 0 };
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};
const retention = (codex) => ({ sessionRetention: { codex } });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-ledger-'));
  const previous = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = previous;
    rmTree(dir);
  });
  const native = path.join(dir, 'native-home');
  fs.mkdirSync(native);
  const home = codexHomeIdentity(native);
  const alias = {
    job_id: 'codex-original',
    cwd: dir,
    started_at: new Date().toISOString(),
    trajectory_dir: path.join(dir, 'trajectory'),
    workspace_root: dir,
  };
  return { dir, home, alias };
}

test('untrusted config is ignored, explicit policy is separate, limits validate strictly', (t) => {
  const { dir } = fixture(t);
  const cfg = path.join(dir, 'config.json');
  const local = path.join(dir, 'cospan.config.json');
  const explicit = path.join(dir, 'explicit.json');
  write(trajectoryConfigFilePath(dir), retention({ enabled: true }));
  write(local, retention({ enabled: true, maxSessions: 1 }));
  write(explicit, retention({ enabled: true, maxIdleDays: null }));
  let loaded = loadEffectiveConfig({ workspaceRoot: dir, explicitConfigPath: explicit });
  assert.deepEqual(
    loaded.retention.ignored.map((r) => r.scope),
    ['trajectory', 'workspace', 'workspace']
  );
  assert.equal(loaded.config.sessionRetention.codex.enabled, true);
  assert.equal(loaded.retention.trusted.enabled, false);
  assert.equal(loaded.config.sessionRetention.codex.maxSessions, 100);
  assert.equal(loaded.overrides['sessionRetention.codex.maxIdleDays'].scope, 'explicit');

  for (const value of [0, -1, 1.5, 1e20, '1', false]) {
    write(cfg, retention({ enabled: true, maxSessions: value }));
    loaded = loadEffectiveConfig({ workspaceRoot: dir });
    assert.equal(loaded.retention.trusted.enabled, false);
    assert.match(loaded.retention.errors[0], /maxSessions must be/);
  }
  write(cfg, retention({ enabled: true, minIdleMinutes: 0, maxIdleDays: null, maxSessions: null }));
  assert.match(loadEffectiveConfig({ globalOnly: true }).retention.errors[0], /requires/);
  write(cfg, retention({ enabled: true, minIdleMinutes: 0, maxIdleDays: null }));
  assert.equal(loadEffectiveConfig({ globalOnly: true }).retention.trusted.enabled, true);
  write(cfg, retention({ enabled: 'true', minIdleMinutes: -1 }));
  assert.equal(loadEffectiveConfig({ globalOnly: true }).retention.errors.length, 2);
});

test('home identity resolves links and rejects a replaced home or split SQLite directory', (t) => {
  const { dir, home } = fixture(t);
  const junction = path.join(dir, 'home-link');
  fs.symlinkSync(home.path, junction, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(
    resolveCodexHome({ CODEX_HOME: 'home-link', CODEX_SQLITE_HOME: home.path }, dir),
    home
  );
  assert.throws(
    () => resolveCodexHome({ CODEX_HOME: home.path, CODEX_SQLITE_HOME: dir }, dir),
    /split CODEX_SQLITE_HOME/
  );
  assert.equal(normalizeCodexHomePath('\\\\?\\C:\\Codex\\Home\\', 'win32'), 'c:\\codex\\home');
  assert.equal(
    normalizeCodexHomePath('\\\\?\\UNC\\Host\\Share\\Home', 'win32'),
    '\\\\host\\share\\home'
  );
  fs.renameSync(home.path, `${home.path}-old`);
  fs.mkdirSync(home.path);
  assert.throws(() => verifyCodexHome(home), /missing or has changed identity/);
});

test('a top-level SQLite config cannot redirect storage, even with the env pinned', (t) => {
  const { home, dir } = fixture(t);
  const file = path.join(home.path, 'config.toml');
  const pinned = { CODEX_HOME: home.path, CODEX_SQLITE_HOME: home.path };
  fs.writeFileSync(
    file,
    `
example = [
  "sqlite_home = '..'", # a string, not a setting
]
"sqlite_home" = "." # relative to config.toml
[profiles.a]
sqlite_home = '..'
`
  );
  assert.deepEqual(resolveCodexHome(pinned, dir), home);
  for (const text of [
    "sqlite_home = '..' # split location",
    String.raw`"\u0073qlite_home" = ".."`,
    'sqlite_home = 42',
    "sqlite_home = '.'\nsqlite_home = '..'",
  ]) {
    fs.writeFileSync(file, text);
    assert.throws(() => resolveCodexHome(pinned, dir), /sqlite_home/);
  }
});

test('both native rollout roots reject junctions that escape the recorded home', (t) => {
  const { dir, home } = fixture(t);
  for (const name of ['sessions', 'archived_sessions']) {
    const external = path.join(dir, `external-${name}`);
    const rollout = path.join(home.path, name);
    fs.mkdirSync(external);
    fs.symlinkSync(external, rollout, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => verifyCodexStorage(home), new RegExp(`${name} directory resolves outside`));
    fs.renameSync(rollout, `${rollout}-old`);
    fs.mkdirSync(rollout);
  }
  assert.deepEqual(verifyCodexStorage(home), home);
});

test('only a fresh native UUID under trusted opt-in becomes owned', (t) => {
  const { dir, home, alias } = fixture(t);
  const job = { ...alias, id: alias.job_id };
  const setup = (spec = {}, env = { CODEX_HOME: home.path }) =>
    prepareWorkerCodexSession({ spec, job, root: dir, env, cwd: dir });
  assert.equal(setup().rememberNativeStart(randomUUID()), undefined);
  assert.equal(fs.existsSync(ledgerPath()), false);

  write(path.join(dir, 'config.json'), retention({ enabled: true }));
  assert.equal(
    setup({ conversation_id: randomUUID() }).rememberNativeStart(randomUUID()),
    undefined
  );
  const fresh = setup();
  assert.equal(fresh.rememberNativeStart('not-a-uuid'), undefined);
  const split = setup({}, { CODEX_HOME: home.path, CODEX_SQLITE_HOME: dir });
  assert.equal(split.rememberNativeStart(randomUUID()), undefined);
  assert.equal(fs.existsSync(ledgerPath()), false);
  const thread = randomUUID();
  const key = fresh.rememberNativeStart(thread);
  assert.equal(readCodexLedger().entries[key].thread_id, thread);
  assert.equal(fresh.rememberNativeStart(randomUUID()), key);
  releaseCodexClaim(key, job.id);
  assert.deepEqual(readCodexLedger().entries[key].claims, {});
});

test('turning off trusted retention during startup prevents admission', (t) => {
  const { dir, home, alias } = fixture(t);
  const config = path.join(dir, 'config.json');
  write(config, retention({ enabled: true }));
  const worker = prepareWorkerCodexSession({
    spec: {},
    job: { ...alias, id: alias.job_id },
    root: dir,
    env: { CODEX_HOME: home.path },
    cwd: dir,
  });
  write(config, retention({ enabled: false }));
  assert.equal(worker.rememberNativeStart(randomUUID()), undefined);
  assert.equal(fs.existsSync(ledgerPath()), false);
});

test('automatic disable bypasses scheduling and collection before ledger reads', async (t) => {
  const { dir } = fixture(t);
  write(path.join(dir, 'config.json'), retention({ enabled: true }));
  write(ledgerPath(), { schemaVersion: 2 });
  const env = { COSPAN_DISABLE_AUTO_GC: '1', COSPAN_TEST_AUTO_GC: '1' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  assert.doesNotThrow(scheduleCodexGc);
  assert.equal(await runAutomaticCodexGc(), null);
});

function agedEntry(t) {
  const { home, alias } = fixture(t);
  const thread = randomUUID();
  const key = admitCodexSession(home, thread, alias);
  changeCodexLedger((ledger, now) => {
    ledger.entries[key].claims = {};
    ledger.entries[key].last_activity_at = now - 2 * DAY_MS;
    return true;
  });
  return { home, alias, thread, key };
}

test('a crashed collector leaves a fence for exact idempotent reconciliation', (t) => {
  const { home, thread, key } = agedEntry(t);
  const dead = spawnSync(process.execPath, ['-e', ''], {
    stdio: 'ignore',
    windowsHide: true,
  }).pid;
  assert.ok(dead > 1);
  const token = acquireCodexLease(home.key);
  assert.equal(fenceCodexDeletion(home.key, key, token, POLICY, {}), true);
  assert.throws(() => untrackCodexSession(thread), /deleting/);
  changeCodexLedger((ledger) => {
    ledger.leases[home.key].expires_at = 0;
    return true;
  });
  assert.equal(acquireCodexLease(home.key), null, 'never take over from a live PID');
  changeCodexLedger((ledger) => {
    ledger.leases[home.key].pid = dead;
    return true;
  });
  const replacement = acquireCodexLease(home.key);
  assert.notEqual(replacement, token);
  assert.equal(readCodexLedger().entries[key].status, 'uncertain');
  assert.throws(() => commitCodexDeletion(home.key, key, token, { outcome: 'deleted' }), /token/);
  assert.equal(fenceCodexDeletion(home.key, key, replacement, POLICY, {}), true);
  commitCodexDeletion(home.key, key, replacement, { outcome: 'already_deleted' });
  const settled = readCodexLedger().entries[key];
  assert.equal(settled.status, 'deleted');
  assert.equal(settled.aliases, undefined);
  assert.equal(settled.alias_refs.length, 1);
});

test('unexpected post-send RPC errors keep the fence and prevent resume and untrack', async (t) => {
  const { home, thread, key, alias } = agedEntry(t);
  const token = acquireCodexLease(home.key);
  assert.equal(fenceCodexDeletion(home.key, key, token, POLICY, {}), true);
  const rpc = { request: async () => ({ error: { code: -32603, message: 'delete failed' } }) };
  const result = await deleteCodexSession(rpc, thread);
  assert.equal(result.outcome, 'uncertain');
  commitCodexDeletion(home.key, key, token, result);
  const entry = readCodexLedger().entries[key];
  assert.equal(entry.status, 'uncertain');
  assert.equal(entry.delete_fence.token, token);
  assert.equal(entry.delete_fence.may_have_been_sent, true);
  const source = { id: alias.job_id, conversation_id: thread, codex_session_key: key };
  assert.throws(() => reserveCodexSession(source, alias.trajectory_dir, 'next'), /uncertain/);
  assert.throws(() => untrackCodexSession(thread), /uncertain/);
});

test('a stale promoted claim cannot block GC or clear a replacement claim', (t) => {
  const { key } = agedEntry(t);
  const dead = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true }).pid;
  assert.ok(dead > 1);
  changeCodexLedger((ledger) => {
    ledger.entries[key].claims = {
      stale: promotedCodexClaim(dead),
      replaced: promotedCodexClaim(dead),
    };
    return true;
  });
  const observed = readCodexLedger();
  changeCodexLedger((ledger) => {
    ledger.entries[key].claims.replaced = promotedCodexClaim();
    return true;
  });
  assert.equal(recoverStaleCodexClaims(observed), true);
  const claims = readCodexLedger().entries[key].claims;
  assert.equal(claims.stale, undefined);
  assert.equal(claims.replaced.pid, process.pid);
});

function concurrentScript(source, args, output) {
  const fd = fs.openSync(output, 'w');
  let child;
  try {
    child = spawn(process.execPath, ['--input-type=module', '-e', source, ...args], {
      windowsHide: true,
      stdio: ['ignore', fd, fd],
    });
  } finally {
    fs.closeSync(fd);
  }
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      const text = fs.readFileSync(output, 'utf8');
      if (code === 0) resolve(text.trim());
      else reject(new Error(text));
    });
  });
}

test('two processes cannot reserve and fence the same Codex session', async (t) => {
  const { home, alias, thread, key } = agedEntry(t);
  const token = acquireCodexLease(home.key);
  const claimScript = `
    import { reserveCodexSession } from './src/runtime/jobs/codex-session-claims.mjs';
    const [id, thread, traj] = process.argv.slice(1);
    try {
      const row = reserveCodexSession({ id, conversation_id: thread }, traj, 'codex-next');
      console.log(row?.key ? 'reserved' : 'not_reserved');
    } catch (error) { if (!/deleting/.test(error.message)) throw error; console.log('fenced'); }
  `;
  const gcScript = `
    import { fenceCodexDeletion } from './src/runtime/jobs/codex-session-leases.mjs';
    const [home, key, token, policy] = process.argv.slice(1);
    const fenced = fenceCodexDeletion(home, key, token, JSON.parse(policy), {});
    console.log(fenced ? 'sent' : 'protected');
  `;
  const result = await Promise.all([
    concurrentScript(
      claimScript,
      [alias.job_id, thread, alias.trajectory_dir],
      path.join(alias.cwd, 'race-claim')
    ),
    concurrentScript(
      gcScript,
      [home.key, key, token, JSON.stringify(POLICY)],
      path.join(alias.cwd, 'race-gc')
    ),
  ]);
  assert.ok(
    [['reserved', 'protected'].join(','), ['fenced', 'sent'].join(',')].includes(result.join(',')),
    result.join(',')
  );
});

test('capacity and tombstone expiry never discard live ownership', (t) => {
  const { home, thread, key, alias } = agedEntry(t);
  assert.equal(untrackCodexSession(thread), thread);
  assert.equal(readCodexLedger().entries[key].status, 'untracked');
  const live = { aliases: [] };
  assert.equal(fitsLedger({ entries: Array.from({ length: 5000 }, () => live) }), true);
  assert.equal(fitsLedger({ entries: Array.from({ length: 5001 }, () => live) }), false);
  assert.equal(fitsLedger({ entries: [{ aliases: new Array(20_001).fill({}) }] }), false);
  assert.equal(fitsLedger({ entries: [{ aliases: ['a'.repeat(16 * 1024 * 1024)] }] }), false);
  changeCodexLedger((ledger, now) => {
    ledger.entries[key].last_activity_at = now - 8 * DAY_MS;
    for (let i = 0; i < 1001; i++) {
      const id = randomUUID();
      ledger.entries[`${home.key}::${id}`] = settleCodexEntry(
        { home, thread_id: id, aliases: [] },
        'deleted',
        now - i
      );
    }
    return true;
  });
  changeCodexLedger(() => true);
  const entries = readCodexLedger().entries;
  assert.equal(Object.keys(entries).length, 1001);
  assert.deepEqual(entries[key].aliases, [alias]);
  const source = { id: alias.job_id, conversation_id: thread, codex_session_key: key };
  assert.deepEqual(reserveCodexSession(source, alias.trajectory_dir, 'next'), { home, key });
  write(ledgerPath(), { schemaVersion: 2 });
  assert.throws(readCodexLedger, /corrupt, or unsupported/);
});

test('unfiltered last ignores a bad Codex ledger only for an unmanaged selection', (t) => {
  const { dir } = fixture(t);
  const trajectory = workspaceTrajectoryDir(dir);
  const job = (id, target) => ({
    id,
    target,
    status: 'done',
    conversation_id: randomUUID(),
    started_at: new Date().toISOString(),
  });
  const append = (row) => updateTrajectoryState(trajectory, (state) => state.jobs.push(row));
  const latest = (to) => resolveContinuationSourceJob({ last: true, to }, dir).job;
  write(ledgerPath(), { schemaVersion: 2 });
  assert.throws(() => latest(), /corrupt, or unsupported/);
  append(job('claude', 'claude'));
  assert.equal(latest().id, 'claude');
  assert.throws(() => latest('codex'), /corrupt, or unsupported/);
  const unmanaged = job('legacy', 'codex');
  append(unmanaged);
  assert.equal(latest().id, 'legacy');
  assert.equal(reserveCodexSession(unmanaged, trajectory, 'next'), null);
  append({ ...job('managed', 'codex'), codex_session_key: 'known' });
  assert.throws(() => latest(), /corrupt, or unsupported/);
});

test('count pressure includes protected roots; idle, defer and backoff are independent', () => {
  const now = 10 * DAY_MS;
  const entry = (days, fields) => ({
    last_activity_at: now - days * DAY_MS,
    thread_id: randomUUID(),
    status: 'tracked',
    ...fields,
  });
  const entries = [
    ['active', entry(3, { claims: { job: { kind: 'promoted' } } })],
    ['failed', entry(2, { status: 'failed', next_retry_at: now + 1 })],
    ['busy', entry(1, { deferred_until: now + 1 })],
    ['new', entry(0)],
  ];
  const reasons = (policy, retryFailed) =>
    planCodexHome(entries, policy, { now, retryFailed }).map((row) => row.reason);
  assert.deepEqual(reasons({ ...POLICY, maxIdleDays: null, maxSessions: 3 }), [
    'active_claim',
    'within_limits',
    'within_limits',
    'within_limits',
  ]);
  assert.deepEqual(reasons(POLICY), ['active_claim', 'backoff', 'deferred', 'within_limits']);
  assert.deepEqual(reasons({ ...POLICY, maxSessions: 0, minIdleMinutes: 60 }, true), [
    'active_claim',
    null,
    'deferred',
    'min_idle',
  ]);
  assert.deepEqual([1, 2, 20].map(failureDelay), [300000, 600000, DAY_MS]);
});
