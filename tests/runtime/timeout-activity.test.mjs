import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  diagnosticPacket,
  readObservation,
  readTerminalObservation,
  timeoutRecovery,
} from '../../src/runtime/jobs/diagnostics.mjs';
import { runCospanInHome, seedTrajectory, withTempWorkspace } from '../helpers/sidebar.mjs';

const endMs = Date.parse('2026-01-02T12:00:00Z');
const secondsBeforeTimeout = (seconds) => new Date(endMs - seconds * 1000).toISOString();
const job = {
  id: 'codex-timeout',
  target: 'codex',
  status: 'attention',
  reason: 'hard_timeout',
  conversation_id: 'thread-1',
  timeout: '60m',
  started_at: secondsBeforeTimeout(3600),
  finished_at: secondsBeforeTimeout(0),
};
const bash = (seconds) => ({
  tool: 'bash',
  status: 'running',
  started_at: secondsBeforeTimeout(seconds),
  updated_at: secondsBeforeTimeout(12),
});

function assertActivity(recovery, { idle, running = null, active = false }) {
  assert.equal(recovery.idle_seconds_at_timeout, idle);
  assert.equal(recovery.single_tool_running_seconds, running);
  assert.equal(recovery.active_at_timeout, active);
  assert.equal(recovery.requires_user_confirmation, true);
}

test('activity within the 180s window retains confirmation and the suggested timeout', () => {
  const recovery = timeoutRecovery(job, {
    phase: 'editing',
    last_event_at: secondsBeforeTimeout(180),
  });
  assertActivity(recovery, { idle: 180, active: true });
  assert.equal(recovery.phase, 'editing');
  assert.equal(recovery.at_timeout_ceiling, false);
  assert.equal(recovery.suggested_timeout, '120m');
  assert.match(recovery.note, /Timed out while active \(phase: editing, last event 180s earlier\)/);
  assert.match(recovery.note, /Ask the user whether to continue with a larger timeout/);
});

test('silence outside the 180s window is reported in the recovery note', () => {
  const recovery = timeoutRecovery(job, {
    phase: 'responding',
    last_event_at: secondsBeforeTimeout(181),
  });
  assertActivity(recovery, { idle: 181 });
  assert.match(recovery.note, /No activity for 181s before timeout. Check for a stall or blockage/);
  assert.match(recovery.note, /Ask the user/);
});

test('zero events, absent progress and invalid timestamps have unknown activity times', () => {
  for (const snapshot of [undefined, { last_event_at: null }, { last_event_at: 'invalid' }]) {
    const recovery = timeoutRecovery(job, snapshot);
    assertActivity(recovery, { idle: null });
    assert.match(recovery.note, /No activity events recorded before timeout/);
  }
});

test('progress files containing JSON scalars or arrays use the empty observation', () =>
  withTempWorkspace(({ home }) => {
    const persisted = { ...job, progress_file: path.join(home, 'job.progress.json') };
    for (const value of ['just a string', 123, [], ['item'], true, null]) {
      fs.writeFileSync(persisted.progress_file, JSON.stringify(value));
      const observed = readObservation(persisted, 'running');
      assert.equal(Object.hasOwn(observed, '0'), false);
      assert.deepEqual(observed.recent_activities, []);
      assert.equal(observed.latest_text, null);
      assert.equal(observed.last_event_at, null);
      assert.deepEqual(observed.warnings, ['No activity record is available for this job yet.']);
      assertActivity(timeoutRecovery(persisted), { idle: null });
    }
  }));

test('a long-running single tool overrides recent events at and above 600s', () => {
  for (const running of [600, 780]) {
    const recovery = timeoutRecovery(job, {
      last_event_at: secondsBeforeTimeout(12),
      recent_activities: [bash(running)],
    });
    assertActivity(recovery, { idle: 12, running });
    assert.match(
      recovery.note,
      new RegExp(`running for ${running}s without a recent tool completion`)
    );
    assert.match(recovery.note, /Check for a stall or loop. Ask the user/);
  }
});

test('a short-running tool does not override recent events', () => {
  const recovery = timeoutRecovery(job, {
    last_event_at: secondsBeforeTimeout(12),
    recent_activities: [bash(45)],
  });
  assertActivity(recovery, { idle: 12, running: 45, active: true });
});

test('later completion can be recorded on an earlier entry', () => {
  const snapshot = {
    last_event_at: secondsBeforeTimeout(12),
    recent_activities: [
      {
        tool: 'read_file',
        status: 'done',
        started_at: secondsBeforeTimeout(900),
        updated_at: secondsBeforeTimeout(800),
      },
      bash(780),
    ],
  };
  assertActivity(timeoutRecovery(job, snapshot), { idle: 12, running: 780 });
  for (const status of ['done', 'error']) {
    snapshot.recent_activities[0].status = status;
    snapshot.recent_activities[0].updated_at = secondsBeforeTimeout(20);
    assertActivity(timeoutRecovery(job, snapshot), { idle: 12, active: true });
  }
});

test('a newly started tool does not hide an older running tool', () => {
  const recovery = timeoutRecovery(job, {
    last_event_at: secondsBeforeTimeout(12),
    recent_activities: [bash(780), bash(45)],
  });
  assertActivity(recovery, { idle: 12, running: 780 });
});

test('only a recent later tool completion clears a long-running tool diagnostic', () => {
  const completed = {
    tool: 'read_file',
    status: 'done',
    started_at: secondsBeforeTimeout(710),
  };
  for (const secondsAgo of [700, 600, 599, 30]) {
    const recovery = timeoutRecovery(job, {
      phase: 'responding',
      last_event_at: secondsBeforeTimeout(10),
      recent_activities: [
        bash(720),
        { ...completed, updated_at: secondsBeforeTimeout(secondsAgo) },
      ],
    });
    if (secondsAgo >= 600) {
      assertActivity(recovery, { idle: 10, running: 720 });
      assert.match(recovery.note, /running for 720s without a recent tool completion/);
    } else {
      assertActivity(recovery, { idle: 10, active: true });
    }
  }
});

test('missing finish time falls back to the clock and future timestamps clamp to zero', (t) => {
  t.mock.method(Date, 'now', () => endMs);
  const snapshot = {
    last_event_at: secondsBeforeTimeout(-1),
    recent_activities: [bash(-1)],
  };
  for (const finished_at of [undefined, 'invalid']) {
    assertActivity(timeoutRecovery({ ...job, finished_at }, snapshot), {
      idle: 0,
      running: 0,
      active: true,
    });
  }
});

test('terminal observe and diagnostics read persisted activity and respect the 120m ceiling', () =>
  withTempWorkspace(({ repo, home }) => {
    const atCeiling = {
      ...job,
      reason: 'response_timeout',
      timeout: '120m',
      progress_file: path.join(home, 'job.progress.json'),
      result_file: path.join(home, 'job.result.md'),
    };
    const snapshot = { phase: 'responding', last_event_at: secondsBeforeTimeout(12) };
    fs.writeFileSync(atCeiling.progress_file, JSON.stringify(snapshot));
    seedTrajectory(repo, [atCeiling]);
    const result = runCospanInHome(['observe', atCeiling.id], { cwd: repo, home });
    assert.equal(result.code, 5, result.stderr);
    assert.ok(Buffer.byteLength(result.stdout, 'utf8') <= 8192);
    const observed = JSON.parse(result.stdout);
    const { recovery } = observed;
    assertActivity(recovery, { idle: 12, active: true });
    assert.equal(recovery.suggested_timeout, '120m');
    assert.equal(recovery.at_timeout_ceiling, true);
    assert.match(recovery.note, /120m hard ceiling/);
    assert.doesNotMatch(recovery.note, /larger timeout/);
    assert.match(observed.summary, /while active \(phase: responding, last event 12s earlier\)/);
    assert.match(observed.summary, /Ask the user whether to continue within the 120m ceiling/);
    assert.deepEqual(diagnosticPacket(atCeiling).recovery, recovery);

    const oversized = { ...snapshot, latest_text: { text: '诊断'.repeat(5000) } };
    fs.writeFileSync(atCeiling.progress_file, JSON.stringify(oversized));
    const bounded = readObservation(atCeiling);
    assert.equal(bounded.truncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded) + '\n', 'utf8') <= 8192);

    fs.writeFileSync(atCeiling.progress_file, '{');
    assertActivity(timeoutRecovery(atCeiling), { idle: null });
    assertActivity(timeoutRecovery({ ...atCeiling, progress_file: atCeiling.result_file }), {
      idle: null,
    });
    assertActivity(timeoutRecovery(atCeiling, snapshot), { idle: 12, active: true });
  }));

test('terminal timeout summaries distinguish silence, a stalled tool and absent events', () =>
  withTempWorkspace(({ home }) => {
    const persisted = {
      ...job,
      progress_file: path.join(home, 'job.progress.json'),
      result_file: path.join(home, 'job.result.md'),
    };
    const cases = [
      [{ last_event_at: secondsBeforeTimeout(181) }, /No activity for 181s before timeout/],
      [
        { last_event_at: secondsBeforeTimeout(12), recent_activities: [bash(780)] },
        /single tool call was running for 780s/,
      ],
      [{}, /No activity events recorded before timeout/],
    ];
    for (const [snapshot, message] of cases) {
      fs.writeFileSync(persisted.progress_file, JSON.stringify(snapshot));
      const observed = readTerminalObservation(persisted, 'attention');
      assert.match(observed.summary, message);
      assert.match(observed.summary, /Check for a stall/);
      assert.match(observed.summary, /Ask the user whether to continue/);
    }
  }));

test('terminal timeout without a conversation asks the user before restarting', () => {
  const failed = { ...job, status: 'error', conversation_id: null };
  const observed = readTerminalObservation(failed, 'error');
  assert.equal(observed.status, 'error');
  assert.equal(observed.reason, 'hard_timeout');
  assert.equal(observed.conversation_id, null);
  assert.equal(observed.recovery.continue, null);
  assert.match(observed.recovery.restart, /^cospan restart /);
  assert.match(observed.summary, /Ask the user before restarting\.$/);
  assertActivity(observed.recovery, { idle: null });
});

test('observe reports activity persisted by a real worker hard timeout with the fake CLI', () =>
  withTempWorkspace(({ repo, home }) => {
    const context = {
      cwd: repo,
      home,
      env: { FAKE_AGY_DELAY_MS: '120000', COSPAN_NO_UPDATE_CHECK: '1' },
    };
    const launch = runCospanInHome(
      ['send', '--to', 'agy', '--timeout', '5s', '--json', '--prompt', 'Read a file'],
      context
    );
    assert.equal(launch.code, 0, launch.stderr);
    const { job_id: id } = JSON.parse(launch.stdout);
    const settled = runCospanInHome(['wait', id, '--timeout', '30s'], context);
    if (settled.code === 2) runCospanInHome(['cancel', id], context);
    assert.equal(settled.code, 5, settled.stderr + settled.stdout);

    const result = runCospanInHome(['observe', id], context);
    assert.equal(result.code, 5, result.stderr + result.stdout);
    const observed = JSON.parse(result.stdout);
    assert.equal(observed.status, 'attention');
    assert.equal(observed.reason, 'hard_timeout');
    assert.match(observed.details.snapshot, /\.progress\.json$/);
    const progress = JSON.parse(fs.readFileSync(observed.details.snapshot, 'utf8'));
    const lastEventMs = Date.parse(progress.last_event_at);
    assert.ok(Number.isFinite(lastEventMs));
    assert.ok(
      progress.recent_activities.some(
        ({ tool, status }) => tool === 'read_file' && status === 'done'
      )
    );
    const idle = Math.max(0, Math.floor((Date.parse(observed.finished_at) - lastEventMs) / 1000));
    assertActivity(observed.recovery, { idle, active: true });
    assert.equal(observed.recovery.phase, 'investigating');
  }));

test('Flow timeout recovery shares activity facts and treats stage records as stages', () => {
  const flow = {
    ...job,
    id: 'flow-timeout',
    target: 'flow',
    status: 'error',
    conversation_id: null,
  };
  const stage = { ...bash(780), tool: 'draft:analyze' };
  const recovery = timeoutRecovery(flow, {
    phase: 'draft',
    last_event_at: secondsBeforeTimeout(12),
    recent_activities: [stage],
  });
  assertActivity(recovery, { idle: 12, active: true });
  assert.equal(recovery.continue, 'cospan flow continue flow-timeout --timeout 120m');
  assert.match(recovery.note, /while active \(phase: draft, last event 12s earlier\)/);
  assert.match(recovery.note, /ask the user whether to resume or rerun/);
});
