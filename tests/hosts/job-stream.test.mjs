import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  callerSessionFor,
  canContinueHostJob,
  continueHostJob,
  dispatchHostJob,
  hostJobMeta,
  listHostTargets,
  lookupHostJob,
  watchJob,
} from '../../src/hosts/job-stream.mjs';
import { getHarness } from '../../src/runtime/harnesses/index.mjs';
import { atomicJSON } from '../../src/runtime/jobs/state-lock.mjs';
import { pidAlive, updateJob } from '../../src/runtime/jobs/store.mjs';
import { FAKE_FILES } from '../helpers/paths.mjs';
import { runCospanInHome, seedTrajectory, withTempWorkspace } from '../helpers/sidebar.mjs';

function agyStep(step_index, state, tool_name = 'read_file', tool_info = {}) {
  return {
    event: 'step_update',
    step_update: { step_type: 'tool', step_index, tool_name, state, tool_info },
  };
}

test('agy delivers late tool completions without displacing the five observed activities', () => {
  const seen = [];
  const stream = getHarness('agy').createStreamSession({
    onActivity: (item) => seen.push([item.step_index, item.status]),
  });
  for (let i = 1; i <= 6; ++i) stream.acceptEvent(agyStep(i, 'ACTIVE'));
  const before = stream.snapshot();
  stream.acceptEvent(agyStep(1, 'DONE', 'run_command', { parameters: 'npm test' }));
  const after = stream.snapshot();
  assert.deepEqual(seen.at(-1), [1, 'done']);
  assert.deepEqual(after.recent_activities, before.recent_activities);
  assert.equal(after.phase, before.phase);
  assert.deepEqual(
    after.recent_activities.map((item) => item.step_index),
    [2, 3, 4, 5, 6]
  );
});

async function collect(ref) {
  const events = [];
  for await (const event of watchJob(ref, { pollMs: 10, signal: AbortSignal.timeout(10000) })) {
    assert.deepEqual(JSON.parse(JSON.stringify(event)), event);
    events.push(event);
  }
  return events;
}

function fixture(repo, target, status = 'running') {
  const root = fs.realpathSync.native(repo);
  const id = `${target}-sample`;
  const pid = process.pid;
  const job = {
    id,
    target,
    pid,
    status,
    started_at: '2026-01-01T00:00:00Z',
    worker_identity: { pid, born: '2000-01-01T00:00:00Z' },
    result_file: path.join(root, 'result.md'),
    progress_file: path.join(root, 'progress.json'),
    events_file: path.join(root, 'events.jsonl'),
    spec_file: path.join(root, 'spec.json'),
  };
  seedTrajectory(root, [job]);
  fs.writeFileSync(job.result_file, 'Report\n');
  return { root, job };
}

test('AGY replays six starts, late completions and one failure without leaking tool bodies', () =>
  withTempWorkspace(async ({ repo }) => {
    const ref = fixture(repo, 'agy', 'done');
    const commands = ['pwd', 'env', 'git diff', 'curl --user alice:private', 'ls', 'echo ok'];
    const outputs = [
      'workspace',
      'private',
      'Authorization: private',
      'private',
      ' {"private":1}',
      'ok',
    ];
    const starts = commands.map((cmd, i) =>
      agyStep(i, 'ACTIVE', 'run_command', {
        parameters: { CommandLine: cmd, ignored: 'private' },
      })
    );
    const ends = outputs.map((output, i) =>
      agyStep(i, i === 2 ? 'ERROR' : 'DONE', 'run_command', { output })
    );
    const read = agyStep(6, 'DONE', 'read_file', { parameters: { Path: 'x' }, output: 'private' });
    fs.writeFileSync(
      ref.job.events_file,
      [...starts, ...ends, ends[0], read].map((e) => JSON.stringify(e)).join('\r\n')
    );
    const events = await collect(ref);
    const tools = events.filter((event) => event.type === 'tool');
    const calls = tools.filter((event) => event.status === 'running');
    const results = tools.filter((event) => event.status !== 'running');
    assert.equal(calls.length, 7);
    assert.deepEqual(
      results.map((e) => e.id),
      calls.map((e) => e.id)
    );
    assert.equal(results[0].output, 'workspace');
    assert.equal(results[2].status, 'error');
    assert.deepEqual(calls.at(-1).args, { path: 'x' });
    assert.doesNotMatch(JSON.stringify(events), /private/);
    assert.equal(events.at(-1).report, 'Report');
  }));

test('settlement prefers committed state and usage over the earlier terminal sidecar', () =>
  withTempWorkspace(async ({ repo }) => {
    const ref = fixture(repo, 'codex');
    const { job, root } = ref;
    atomicJSON(`${job.result_file}.status.json`, { status: 'error', reason: 'stale' });
    const usage = { input_tokens: 41, output_tokens: 9 };
    const stream = watchJob(ref, { pollMs: 1 });
    const terminal = stream.next();
    // Allow the first poll to consume the sidecar while state.json still says running.
    await new Promise((resolve) => setTimeout(resolve, 30));
    updateJob(job.id, { status: 'done', reason: null, usage }, root);
    const { value } = await terminal;
    assert.deepEqual(value, {
      type: 'settled',
      status: 'done',
      reason: null,
      usage,
      report: 'Report',
    });
    assert.equal((await stream.next()).done, true);
  }));

test('a blocked flow keeps JSON in its report even if state never catches up', () =>
  withTempWorkspace(async ({ repo }) => {
    const ref = fixture(repo, 'flow');
    const report = 'Approval needed\n\n{"next":"deploy"}';
    fs.writeFileSync(ref.job.result_file, report);
    atomicJSON(`${ref.job.result_file}.status.json`, { status: 'attention', reason: 'blocked' });
    atomicJSON(path.join(ref.root, `${ref.job.id}.trace.json`), {
      steps: [
        { stage: 'plan', status: 'done' },
        { stage: 'review', role: 'qa', status: 'running' },
        { stage: 'ship', status: 'canceled' },
      ],
    });
    assert.equal(canContinueHostJob(ref.job), false);
    await assert.rejects(continueHostJob(ref, 'go'), /cannot be continued/);
    const events = await collect(ref);
    assert.deepEqual(
      events.slice(0, -1).map((e) => [e.type, e.name, e.status]),
      [
        ['flow_step', 'plan', 'done'],
        ['flow_step', 'review:qa', 'running'],
        ['flow_step', 'ship', 'error'],
      ]
    );
    assert.deepEqual(events.at(-1), {
      type: 'settled',
      status: 'attention',
      reason: 'blocked',
      report,
      usage: null,
    });
  }));

test('running worker and flow watches never spawn synchronous process inspectors', (t) =>
  withTempWorkspace(async ({ repo }) => {
    const inspector = t.mock.method(childProcess, 'spawnSync', () => {
      throw new Error('Polling must not spawn a process');
    });
    syncBuiltinESMExports();
    try {
      for (const target of ['agy', 'flow']) {
        const ref = fixture(repo, target);
        atomicJSON(ref.job.progress_file, { phase: 'review' });
        fs.writeFileSync(ref.job.events_file, JSON.stringify(agyStep(1, 'ACTIVE')) + '\n');
        const controller = new AbortController();
        const stream = watchJob(ref, { signal: controller.signal, pollMs: 5 });
        const first = (await stream.next()).value;
        if (target === 'agy') {
          assert.equal(first.name, 'read_file');
          assert.equal((await stream.next()).value.text, 'read_file');
          fs.appendFileSync(ref.job.events_file, JSON.stringify(agyStep(1, 'DONE')) + '\n');
          assert.equal((await stream.next()).value.status, 'done');
        } else {
          assert.deepEqual(first, { type: 'activity', text: 'review' });
          atomicJSON(ref.job.progress_file, { phase: 'shipping' });
          assert.equal((await stream.next()).value.text, 'shipping');
        }
        const waiting = stream.next();
        controller.abort();
        await assert.rejects(waiting, { name: 'AbortError' });
      }
      assert.equal(inspector.mock.callCount(), 0);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  }));

test('all registered harnesses stream paired JSON-safe events without raw diagnostics', () =>
  withTempWorkspace(async ({ repo, home }) => {
    for (const [target, bin] of Object.entries(FAKE_FILES)) {
      const launch = runCospanInHome(['send', '--to', target, '--prompt', 'Inspect', '--json'], {
        cwd: repo,
        home,
        env: {
          [`${target.toUpperCase()}_BIN`]: bin,
          FAKE_GROK_TOUCH_FILE: 'notes.txt',
          FAKE_CLAUDE_FAIL: '1',
        },
      });
      assert.equal(launch.code, 0, launch.stderr);
      const ref = lookupHostJob(JSON.parse(launch.stdout).job_id, repo);
      const events = await collect(ref);
      const tools = events.filter((event) => event.type === 'tool');
      assert.equal(tools[0].status, 'running', target);
      assert.equal(tools[1].status, 'done', target);
      assert.equal(tools[0].id, tools[1].id);
      assert.doesNotMatch(JSON.stringify(events), /# temp repo|last_snapshot/);
      const end = events.at(-1);
      assert.equal(end.status, target === 'claude' ? 'error' : 'done');
      if (target === 'claude') assert.match(end.report, /Simulated claude stream failure/);
      else assert.match(end.report, /Inspect/);
    }
  }));

test('host dispatch and follow-up retain the native session, caller identity and permissions', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const saved = {
      AGY_BIN: process.env.AGY_BIN,
      COSPAN_CONFIG_DIR: process.env.COSPAN_CONFIG_DIR,
    };
    process.env.AGY_BIN = FAKE_FILES.agy;
    process.env.COSPAN_CONFIG_DIR = home;
    const workers = [];
    try {
      const caller = { host: 'test-host', session: 'test-session' };
      assert.ok(listHostTargets().includes('agy'));
      const initial = await dispatchHostJob('agy', 'Check repository', {
        ...caller,
        cwd: repo,
        flags: ['--restricted', '--raw'],
      });
      workers.push(initial.job.pid);
      assert.equal(hostJobMeta(initial.job).task, 'Check repository');
      assert.equal(canContinueHostJob(initial.job), true);
      const result = (await collect(initial)).at(-1);
      assert.match(result.report, /resumed=false/);
      const next = await continueHostJob(initial, 'Check again', caller);
      workers.push(next.job.pid);
      assert.equal(next.job.continued_from, initial.job.id);
      assert.equal(callerSessionFor(next.job), caller.session);
      assert.equal(next.job.caller_host, caller.host);
      assert.match((await collect(next)).at(-1).report, /sandbox=true resumed=true/);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      // A settled report can precede the worker's last write to the temporary home.
      const deadline = Date.now() + 5000;
      while (workers.some(pidAlive) && Date.now() < deadline) await delay(20);
    }
  }));

test('agy reports denied calls alongside the original send and continue replies', async () => {
  await withTempWorkspace(async ({ repo, home }) => {
    let id;
    const cases = [
      { reply: '', expected: 'agy denied 1 Bash call.', forbid: /private-command/ },
      {
        reply: 'I will check.',
        cmd: 'git status -- /Users/alice/secret-token-dir',
        expected: 'agy denied 1 Bash call (git status).',
        forbid: /alice|secret-token-dir/,
      },
      {
        reply: 'Completed via read_file.',
        cmd: 'rg --max-columns 300 "SECRET_KEY=sk-123" /private/path',
        expected: 'agy denied 1 Bash call (rg).',
        forbid: /SECRET_KEY|sk-123|private\/path/,
      },
    ];
    for (const { reply, cmd, expected, forbid } of cases) {
      const args = id ? ['continue', '--id', id] : ['send', '--to', 'agy', '--readonly'];
      const started = runCospanInHome([...args, '--json', '--prompt', 'Review'], {
        cwd: repo,
        home,
        env: { FAKE_AGY_DENIED_REPLY: reply, ...(cmd ? { FAKE_AGY_DENIED_CMD: cmd } : {}) },
      });
      assert.equal(started.code, 0, started.stderr);
      id = JSON.parse(started.stdout).job_id;
      const wait = runCospanInHome(['wait', id, '--timeout', '10s'], { cwd: repo, home });
      assert.equal(wait.code, 0, wait.stdout);
      const result = runCospanInHome(['result', id], { cwd: repo, home });
      assert.equal(result.code, 0);
      assert.equal(result.stdout, wait.stdout);
      assert.ok(result.stdout.includes(`${reply}\n\n---\n[cospan warning] ${expected}`));
      assert.doesNotMatch(result.stdout, forbid);
    }
  });
});
