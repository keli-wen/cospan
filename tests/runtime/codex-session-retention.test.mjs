import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { workspaceTrajectoryDir } from '../../src/runtime/targets/config.mjs';
import { codexHomeIdentity } from '../../src/runtime/targets/codex-home.mjs';
import {
  DAY_MS,
  changeCodexLedger,
  promotedCodexClaim,
  sessionKey,
} from '../../src/runtime/jobs/codex-session-ledger.mjs';
import { pidAlive, updateTrajectoryState } from '../../src/runtime/jobs/store.mjs';
import { buildChildEnv, FAKE_FILES, rmTree, runCospan } from '../helpers/windows.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-retention-'));
  const cwd = path.join(dir, 'workspace');
  const native = path.join(dir, 'native');
  const home = path.join(dir, 'cospan');
  for (const folder of [cwd, native, home]) fs.mkdirSync(folder);
  const previous = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = home;
  const trajectory = workspaceTrajectoryDir(cwd);
  const launched = new Set();
  const env = buildChildEnv(
    {
      ...Object.fromEntries(
        Object.entries(FAKE_FILES).map(([id, bin]) => [`${id.toUpperCase()}_BIN`, bin])
      ),
      COSPAN_HOME: home,
      COSPAN_CONFIG_DIR: home,
      COSPAN_NO_UPDATE_CHECK: '1',
      COSPAN_TEST: '1',
      CODEX_HOME: native,
      FAKE_CODEX_AUTO_UUID: '1',
      FAKE_CODEX_RECORD_SESSIONS: '1',
    },
    ['COSPAN_CONFIG', 'CODEX_SQLITE_HOME', 'COSPAN_TEST_AUTO_GC', 'COSPAN_DISABLE_AUTO_GC']
  );
  const ledger = path.join(home, 'native-sessions', 'codex.json');
  const f = {
    dir,
    cwd,
    home,
    native,
    trajectory,
    env,
    ledger,
    state: () => readJson(path.join(trajectory, 'state.json')),
    entries: () => Object.values(readJson(ledger).entries),
    command: (args, extra = {}) => runCospan(args, { cwd, env: { ...env, ...extra } }),
    track(id) {
      launched.add(id);
      return id;
    },
  };
  t.after(async () => {
    try {
      if (launched.size) await settleLaunchedJobs(f, launched);
    } finally {
      if (previous === undefined) delete process.env.COSPAN_HOME;
      else process.env.COSPAN_HOME = previous;
    }
    rmTree(dir);
  });
  return f;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data));

function configure(f, opts = {}) {
  writeJson(path.join(f.home, 'config.json'), {
    sessionRetention: { codex: { enabled: true, maxIdleDays: 1, minIdleMinutes: 0, ...opts } },
  });
}

function ok(f, args, extra) {
  const result = f.command(args, extra);
  assert.equal(result.code, 0, `${args.join(' ')}: ${result.stderr}\n${result.stdout}`);
  return result.stdout;
}

function send(f, extra) {
  return f.track(
    JSON.parse(ok(f, ['send', '--to', 'codex', '--json', '--prompt', 'test'], extra)).job_id
  );
}

function continueJob(f, selector, extra) {
  return f.track(
    JSON.parse(ok(f, ['continue', ...selector, '--json', '--prompt', 'follow up'], extra)).job_id
  );
}

async function settleLaunchedJobs(f, launched) {
  const running = () =>
    f
      .state()
      .jobs.filter(
        (job) => (launched.has(job.id) || launched.has(job.flow_id)) && pidAlive(job.pid)
      );
  for (const { id } of running()) {
    f.command(['cancel', id]);
    f.command(['wait', id, '--timeout', '10s']);
  }
  await until(() => running().length === 0);
  if (fs.existsSync(f.ledger)) {
    await until(() =>
      Object.values(readJson(f.ledger).leases || {}).every((lease) => !pidAlive(lease.pid))
    );
  }
}

async function until(check) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail('worker did not publish expected session state');
}

async function wait(f, jobId, { managed = false } = {}) {
  ok(f, ['wait', jobId, '--timeout', '30s']);
  const job = f.state().jobs.find((row) => row.id === jobId);
  await until(() => !pidAlive(job?.pid));
  if (managed) {
    await until(() => f.entries().every((e) => !e.claims?.[jobId]));
  }
  return job;
}

function age(f, threadId) {
  const data = readJson(f.ledger);
  const entry = Object.values(data.entries).find((e) => e.thread_id === threadId);
  entry.last_activity_at = Date.now() - 2 * DAY_MS;
  writeJson(f.ledger, data);
  return entry.last_activity_at;
}

function rollTrajectory(f) {
  updateTrajectoryState(f.trajectory, (state) => {
    const finished = new Date().toISOString();
    for (let i = 0; i < 55; i++) {
      state.completed_seq = (Number.isInteger(state.completed_seq) ? state.completed_seq : 0) + 1;
      state.jobs.push({
        id: `fixture-${randomUUID()}`,
        target: 'agy',
        status: 'done',
        finished_at: finished,
        completed_seq: state.completed_seq,
      });
    }
  });
  assert.equal(f.state().jobs.length, 50);
}

test('defaults, explicit-only policy, ask, and legacy continue do not enroll', async (t) => {
  const f = fixture(t);
  const first = await wait(f, send(f));
  const explicit = path.join(f.dir, 'explicit.json');
  writeJson(explicit, { sessionRetention: { codex: { enabled: true } } });
  await wait(f, send(f, { COSPAN_CONFIG: explicit }));
  assert.equal(fs.existsSync(f.ledger), false);
  assert.equal(fs.existsSync(path.join(f.native, 'deletes.log')), false);
  assert.notEqual(f.command(['sessions', 'prune', '--config', explicit]).code, 0);
  const empty = JSON.parse(ok(f, ['sessions', 'prune', '--dry-run', '--json']));
  assert.deepEqual(empty.sessions, []);
  assert.equal(empty.enabled, false);

  const env = { FAKE_CODEX_NO_RETENTION: '1' };
  const doctor = JSON.parse(ok(f, ['doctor', '--check', '--json'], env));
  assert.equal(doctor.session_retention.capability, 'disabled');
  configure(f);
  ok(f, ['ask', '--to', 'codex', '--prompt', 'ephemeral']);
  await wait(f, continueJob(f, ['--id', first.id]));
  assert.equal(fs.existsSync(f.ledger), false);
  assert.equal(f.command(['doctor', '--check'], env).code, 1);
});

test('prune preserves manual sessions and shared config', async (t) => {
  const f = fixture(t);
  configure(f);
  const view = JSON.parse(ok(f, ['config', '--json']));
  assert.equal(view.overrides['sessionRetention.codex.enabled'].scope, 'global');
  const checked = JSON.parse(ok(f, ['doctor', '--check', '--json']));
  assert.equal(checked.session_retention.capability, 'supported');
  const job = await wait(f, send(f), { managed: true });
  age(f, job.conversation_id);
  const manual = path.join(f.native, `${randomUUID()}.rollout`);
  const config = path.join(f.native, 'config.toml');
  fs.writeFileSync(manual, 'manual thread');
  fs.writeFileSync(config, '# shared configuration');

  const before = fs.readFileSync(f.ledger, 'utf8');
  for (const args of [['list'], ['prune', '--dry-run']]) {
    const { sessions } = JSON.parse(ok(f, ['sessions', ...args, '--json']));
    assert.equal(sessions[0].eligible, true);
    assert.equal(fs.readFileSync(f.ledger, 'utf8'), before);
    assert.equal(fs.existsSync(path.join(f.native, 'initialized.log')), false);
  }
  const report = JSON.parse(ok(f, ['sessions', 'prune', '--json']));
  assert.deepEqual(
    report.outcomes.map(({ outcome }) => outcome),
    ['deleted']
  );
  assert.equal(fs.existsSync(path.join(f.native, `${job.conversation_id}.rollout`)), false);
  assert.equal(fs.readFileSync(manual, 'utf8'), 'manual thread');
  assert.equal(fs.readFileSync(config, 'utf8'), '# shared configuration');
  assert.equal(f.entries()[0].status, 'deleted');
  rollTrajectory(f);
  const expired = f.command(['continue', '--id', job.id, '--prompt', 'cannot resume']);
  assert.match(expired.stderr, /session expired/);
});

test('list and dry-run project stale claims and leases without changing the ledger', (t) => {
  const f = fixture(t);
  configure(f);
  seedOldSessions(f, 1);
  const original = readJson(f.ledger);
  const [key, entry] = Object.entries(original.entries)[0];
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  assert.ok(dead > 1);
  assert.equal(pidAlive(dead), false);
  const expired = { token: randomUUID(), pid: dead, expires_at: 0 };
  const live = { ...expired, pid: process.pid };
  const unexpired = { ...expired, expires_at: Date.now() + DAY_MS };
  const cases = [
    { status: 'tracked', eligible: true },
    { lease: expired, previous: 'tracked', sent: false, status: 'tracked', eligible: true },
    { lease: expired, previous: 'failed', sent: false, status: 'failed', eligible: true },
    { lease: expired, previous: 'tracked', sent: true, status: 'uncertain', eligible: true },
    { lease: live, status: 'tracked', reason: 'home_busy' },
    { lease: unexpired, status: 'tracked', reason: 'home_busy' },
    { lease: live, previous: 'tracked', sent: true, status: 'deleting', reason: 'deleting' },
    { lease: unexpired, previous: 'tracked', sent: true, status: 'deleting', reason: 'deleting' },
    { claimPid: process.pid, status: 'tracked', reason: 'active_claim' },
  ];
  for (const scenario of cases) {
    const data = structuredClone(original);
    const current = data.entries[key];
    current.claims.worker = promotedCodexClaim(scenario.claimPid ?? dead);
    if (scenario.lease) data.leases[entry.home.key] = scenario.lease;
    if (scenario.previous) {
      current.status = 'deleting';
      current.delete_fence = {
        token: scenario.lease.token,
        previous: scenario.previous,
        may_have_been_sent: scenario.sent,
      };
    }
    writeJson(f.ledger, data);
    const before = fs.readFileSync(f.ledger);
    for (const args of [['list'], ['prune', '--dry-run']]) {
      const {
        sessions: [row],
      } = JSON.parse(ok(f, ['sessions', ...args, '--json']));
      assert.equal(row.status, scenario.status);
      assert.equal(row.eligible, Boolean(scenario.eligible));
      assert.equal(row.skip_reason, scenario.reason ?? null);
      assert.equal(row.last_outcome, scenario.status === 'uncertain' ? 'uncertain' : null);
      assert.deepEqual(fs.readFileSync(f.ledger), before);
    }
    const report = JSON.parse(ok(f, ['sessions', 'prune', '--json']));
    assert.equal(report.outcomes.length, scenario.eligible ? 1 : 0);
    assert.deepEqual(
      report.protected.map((row) => row.skip_reason),
      ['deleting', 'active_claim'].includes(scenario.reason) ? [scenario.reason] : []
    );
    if (scenario.eligible) assert.equal(report.outcomes[0].outcome, 'deleted');
    if (scenario.reason === 'home_busy') {
      assert.equal(report.skipped_homes[0].reason, 'home_busy');
    }
  }
});

for (const selector of [['--last'], ['--last', '--to', 'codex']]) {
  test(`continue ${selector.join(' ')} skips compacted managed sessions`, async (t) => {
    const f = fixture(t);
    configure(f);
    const older = await wait(f, send(f), { managed: true });
    const pruned = await wait(f, send(f), { managed: true });
    age(f, pruned.conversation_id);
    const report = JSON.parse(ok(f, ['sessions', 'prune', '--json']));
    assert.deepEqual(
      report.outcomes.map((row) => row.thread_id),
      [pruned.conversation_id]
    );
    assert.equal(readJson(f.ledger).entries[pruned.codex_session_key].status, 'deleted');
    changeCodexLedger((ledger, now) => {
      ledger.entries[pruned.codex_session_key].settled_at = now - 8 * DAY_MS;
      return true;
    });
    assert.equal(readJson(f.ledger).entries[pruned.codex_session_key], undefined);
    assert.ok(f.state().jobs.some(({ id }) => id === pruned.id));
    const resumed = await wait(f, continueJob(f, selector), { managed: true });
    assert.equal(resumed.conversation_id, older.conversation_id);
    assert.equal(resumed.codex_session_key, older.codex_session_key);
  });
}

test('prune tears down an app-server descendant that leaves the process group', async (t) => {
  const f = fixture(t);
  configure(f);
  seedOldSessions(f, 1);
  const wrapper = path.join(f.dir, 'wrapper.mjs');
  const wrapperPid = path.join(f.native, 'wrapper.pid');
  fs.writeFileSync(
    wrapper,
    `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const args = [${JSON.stringify(FAKE_FILES.codex)}, ...process.argv.slice(2)];
if (args.includes('--stdio')) {
  fs.writeFileSync(${JSON.stringify(wrapperPid)}, String(process.pid));
}
const child = spawn(process.execPath, args,
  { detached: true, stdio: 'inherit', windowsHide: true });
child.once('exit', (code) => process.exit(code ?? 1));
`
  );
  try {
    const report = JSON.parse(
      ok(f, ['sessions', 'prune', '--json'], {
        CODEX_BIN: wrapper,
        FAKE_CODEX_SHUTDOWN_HANG: '1',
      })
    );
    assert.equal(report.ok, true);
    assert.equal(report.outcomes[0].outcome, 'deleted');
    const pids = ['wrapper.pid', 'app-server.pid'].map((file) =>
      Number(fs.readFileSync(path.join(f.native, file), 'utf8'))
    );
    await until(() => pids.every((pid) => !pidAlive(pid)));
    assert.deepEqual(readJson(f.ledger).leases, {});
  } finally {
    for (const file of ['app-server.pid', 'wrapper.pid']) {
      if (!fs.existsSync(path.join(f.native, file))) continue;
      const pid = Number(fs.readFileSync(path.join(f.native, file), 'utf8'));
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  }
});

test('evicted aliases pin the home, refresh activity, and protect active jobs', async (t) => {
  const f = fixture(t);
  configure(f);
  const first = await wait(f, send(f), { managed: true });
  const idle = age(f, first.conversation_id);
  rollTrajectory(f);
  assert.ok(!f.state().jobs.some(({ id }) => id === first.id));
  const alternate = path.join(f.dir, 'other-codex-home');
  fs.mkdirSync(alternate);
  const resumed = continueJob(f, ['--id', first.id], {
    CODEX_HOME: alternate,
    CODEX_SQLITE_HOME: alternate,
    FAKE_CODEX_DELAY_MS: '4000',
  });
  await until(() => f.entries()[0].claims[resumed]?.kind === 'promoted');
  const {
    sessions: [row],
  } = JSON.parse(ok(f, ['sessions', 'list', '--json']));
  assert.equal(row.skip_reason, 'active_claim');
  assert.equal(row.alias_count, 2);
  await wait(f, resumed, { managed: true });
  assert.equal(f.entries().length, 1);
  assert.ok(f.entries()[0].last_activity_at > idle);
  assert.match(fs.readFileSync(path.join(f.native, 'exec.log'), 'utf8'), /resume /);
  assert.equal(fs.existsSync(path.join(alternate, 'exec.log')), false);
  rollTrajectory(f);
  const last = continueJob(f, ['--last', '--to', 'codex'], { CODEX_HOME: alternate });
  await wait(f, last, { managed: true });
  assert.equal(f.entries()[0].aliases.length, 3);
  fs.renameSync(f.native, `${f.native}-old`);
  fs.mkdirSync(f.native);
  const invalid = f.command(['continue', '--id', last, '--prompt', 'must not resume elsewhere'], {
    CODEX_HOME: alternate,
  });
  assert.match(invalid.stderr, /CODEX_HOME is missing or has changed identity/);
});

test('failures survive eviction and can be retried; in-use defers without a penalty', async (t) => {
  const f = fixture(t);
  configure(f);
  const first = await wait(f, send(f), { managed: true });
  age(f, first.conversation_id);
  const fail = f.command(['sessions', 'prune', '--json'], { FAKE_CODEX_DELETE_OUTCOME: 'failed' });
  assert.equal(fail.code, 1);
  assert.equal(JSON.parse(fail.stdout).outcomes[0].outcome, 'uncertain');
  rollTrajectory(f);
  assert.equal(f.entries()[0].attempts, 1);
  assert.ok(f.entries()[0].next_retry_at > Date.now());
  assert.deepEqual(JSON.parse(ok(f, ['sessions', 'prune', '--json'])).outcomes, []);
  const retry = JSON.parse(ok(f, ['sessions', 'prune', '--retry-failed', '--json']));
  assert.equal(retry.outcomes[0].outcome, 'deleted');

  const job = await wait(f, send(f), { managed: true });
  age(f, job.conversation_id);
  const busy = JSON.parse(
    ok(f, ['sessions', 'prune', '--json'], {
      FAKE_CODEX_DELETE_OUTCOME: 'in_use',
    })
  );
  assert.equal(busy.outcomes[0].outcome, 'in_use');
  const busyEntry = f.entries().find((entry) => entry.thread_id === job.conversation_id);
  assert.equal(busyEntry.attempts, 0);
  assert.ok(busyEntry.deferred_until > Date.now());
  ok(f, ['sessions', 'untrack', job.id]);
  const report = JSON.parse(ok(f, ['sessions', 'prune', '--retry-failed', '--json']));
  assert.deepEqual(report.outcomes, []);
  assert.equal(fs.existsSync(path.join(f.native, `${job.conversation_id}.rollout`)), true);
});

test('untracked jobs keep their home across resumes and eviction', async (t) => {
  const f = fixture(t);
  configure(f);
  const first = await wait(f, send(f), { managed: true });
  ok(f, ['sessions', 'untrack', first.id]);
  const alternate = path.join(f.dir, 'alternate');
  fs.mkdirSync(alternate);
  const env = { CODEX_HOME: alternate, CODEX_SQLITE_HOME: alternate };
  const next = await wait(f, continueJob(f, ['--id', first.id], env));
  const again = await wait(f, continueJob(f, ['--id', next.id], env));
  assert.equal(again.codex_session_key, first.codex_session_key);
  rollTrajectory(f);
  assert.ok(!f.state().jobs.some(({ id }) => id === first.id || id === again.id));
  for (const selector of [['--id', first.id], ['--last'], ['--last', '--to', 'codex']]) {
    const resumed = await wait(f, continueJob(f, selector, env));
    assert.equal(resumed.conversation_id, first.conversation_id);
    assert.equal(resumed.codex_session_key, first.codex_session_key);
    rollTrajectory(f);
  }
  assert.equal(f.entries()[0].aliases.length, 6);
  assert.equal(f.entries()[0].status, 'untracked');
  assert.equal(fs.existsSync(path.join(alternate, 'exec.log')), false);
});

test('a corrupt Codex ledger blocks managed resume but leaves Claude --last usable', async (t) => {
  const f = fixture(t);
  configure(f);
  await wait(f, send(f), { managed: true });
  writeJson(f.ledger, { schemaVersion: 1, entries: null });
  const blocked = f.command(['continue', '--last', '--prompt', 'test']);
  assert.notEqual(blocked.code, 0);
  assert.match(blocked.stderr, /Codex session ledger is unreadable, corrupt, or unsupported/);

  const started = JSON.parse(ok(f, ['send', '--to', 'claude', '--json', '--prompt', 'test']));
  const claude = await wait(f, f.track(started.job_id));
  const resumed = await wait(f, continueJob(f, ['--last']));
  assert.equal(resumed.target, 'claude');
  assert.equal(resumed.conversation_id, claude.conversation_id);
});

function seedOldSessions(f, count) {
  const home = codexHomeIdentity(f.native);
  const threads = Array.from({ length: count }, () => randomUUID());
  changeCodexLedger((ledger, now) => {
    for (const thread of threads) {
      ledger.entries[sessionKey(home, thread)] = {
        home,
        thread_id: thread,
        status: 'tracked',
        claims: {},
        aliases: [],
        attempts: 0,
        created_at: now - 2 * DAY_MS,
        last_activity_at: now - 2 * DAY_MS,
      };
    }
    return true;
  });
  return threads;
}

function startCodexFlow(f, env) {
  const flow = path.join(f.cwd, 'retention.mjs');
  fs.writeFileSync(
    flow,
    [
      "import { agent } from 'cospan/flow';",
      "const codex = agent('codex');",
      'export default async ({ prompt }) => codex.run(prompt);',
    ].join('\n')
  );
  return f.track(JSON.parse(ok(f, ['flow', flow, '--json', '--prompt', 'test'], env)).flow_id);
}

test('automatic GC honors disable, cap and throttle across flow and continue', async (t) => {
  const f = fixture(t);
  configure(f, { maxSessions: null });
  const old = seedOldSessions(f, 26);
  const env = { COSPAN_TEST_AUTO_GC: '1' };
  const deleted = () => f.entries().filter((entry) => entry.status === 'deleted');
  const scheduleTime = () => readJson(f.ledger).last_auto_at;
  const leaseFree = () => Object.keys(readJson(f.ledger).leases).length === 0;
  const suppressed = { ...env, COSPAN_DISABLE_AUTO_GC: '1' };
  await wait(f, send(f, suppressed), { managed: true });
  assert.equal(scheduleTime(), undefined);
  ok(f, ['_sessions_gc'], suppressed);
  assert.equal(deleted().length, 0);

  const flowId = startCodexFlow(f, env);
  const flowChild = await waitForFlowChild(f, flowId);
  await until(() => deleted().length === 25 && leaseFree());
  const firstPass = scheduleTime();
  assert.ok(firstPass > 0);
  assert.ok(deleted().every(({ thread_id }) => old.includes(thread_id)));

  const resumed = await wait(f, continueJob(f, ['--id', flowChild.id], env), { managed: true });
  assert.equal(resumed.conversation_id, flowChild.conversation_id);
  assert.equal(scheduleTime(), firstPass);
  assert.equal(deleted().length, 25);
  changeCodexLedger((ledger, now) => {
    ledger.last_auto_at = now - 15 * 60_000;
    return true;
  });
  await wait(f, continueJob(f, ['--id', resumed.id], env), { managed: true });
  await until(() => deleted().length === 26 && leaseFree());
  assert.ok(scheduleTime() > firstPass);
  const flowSession = f.entries().find((entry) => entry.thread_id === flowChild.conversation_id);
  assert.equal(flowSession.status, 'tracked');
  assert.equal(flowSession.aliases.length, 3);
});

async function waitForFlowChild(f, flowId) {
  await wait(f, flowId);
  const child = f.state().jobs.find((job) => job.flow_id === flowId && job.target === 'codex');
  assert.ok(child?.codex_session_key);
  return child;
}
