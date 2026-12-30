import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { continueFlow } from '../../src/cli/flow-continue.mjs';
import { liveJobOutcome, STARTUP_GRACE_MS } from '../../src/runtime/jobs/store.mjs';
import { readFlowJson, runFlowCospan, startCheckpointFlow } from '../helpers/flow.mjs';

test('retry failed step, preserve repeated ordinals, reject edited source and --from', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const a = await coder.run('PROSE_TASK', { stage: 'draft' });
    const b = await a.continue('next', { stage: 'draft' });
    assert.notEqual(a.jobId, b.jobId);
    assert(a.text.includes('Draft RFC') && b.text.includes('resumed=true'));
    const task = fs.existsSync('ready') ? 'TRIGGER_SLOW_STEP' : 'TRIGGER_STEP_FAIL';
    return b.continue(task, { stage: 'publish' });
  `
  );
  f.wait(3);
  assert.deepEqual(
    f.checkpoint().steps.map((s) => s.ordinal),
    [1, 2, 1]
  );
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'yes');
  const launch = f.resume(0, '--json', '--prompt', 'retry safely');
  assert.equal(JSON.parse(launch.stdout).job_id, f.id);
  assert.match(f.resume(1).stderr, /still running/);
  f.wait(0);
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    ['draft', 'draft', 'publish', 'override', 'publish']
  );
  const last = f.jobs().at(-1);
  assert.match(readFlowJson(last.spec_file).prompt, /retry safely/);
  assert.match(f.resume(1).stderr, /No halted or failed step/);
  assert.match(f.resume(1, '--from', 'publish').stderr, /unknown flag "--from"/);
  fs.appendFileSync(f.file, '\n// edited\n');
  assert.match(f.resume(1).stderr, /Flow source changed.*Start a new flow/);
});

test('JS evaluator failure after a fix does not repeat that fix or previous evaluations', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt);
    const r = await refine(s, {
      stage: 'gate',
      evaluator: (_, {round}) => {
        fs.appendFileSync('seen', String(round));
        if (!round) return {pass: false, feedback: 'ADD_GATE_MARKER'};
        if (!fs.existsSync('ready')) throw Error('offline');
        return {pass: true};
      },
    });
    return r;
  `
  );
  f.wait(3);
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'yes');
  assert.match(f.resume(0, '--foreground').stdout, /PASS in 1 fix/);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'seen'), 'utf8'), '011');
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'gate:fix1').length, 1);
});

test('a second interruption preserves adjudication and a passed override stays replayable', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt, { stage: 'dev' });
    const r = await refine(s, {
      stage: 'review',
      evaluator: (_, {round, guidance}) => {
        fs.appendFileSync('seen', String(round));
        if (!round) return {verdict: 'blocked', summary: 'Choose a policy'};
        assert.equal(guidance, 'Keep both');
        if (!fs.existsSync('ready')) throw Error('offline');
        return {pass: true};
      },
    });
    if (r.blocked) return r;
    const task = fs.existsSync('deliver-ready') ? 'OPEN_PR_STEP' : 'TRIGGER_STEP_FAIL';
    return r.continue(task, { stage: 'deliver' });
  `
  );
  f.wait(5);
  f.resume(3, '--prompt', 'Keep both', '--foreground');
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'yes');
  f.resume(3, '--wait');
  fs.writeFileSync(path.join(f.cwd, 'deliver-ready'), 'yes');
  f.resume(0, '--wait');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'seen'), 'utf8'), '011');
  assert.deepEqual(
    f
      .jobs()
      .filter((j) => j.target !== 'flow')
      .map((j) => j.flow_stage),
    ['dev', 'review:fix1', 'deliver', 'deliver']
  );
});

test('failed relaunch keeps original artifacts intact and stops any spawned worker', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt);
    return refine(s, { evaluator: () => ({verdict: 'blocked', summary: 'Need sign-off'}) });
  `
  );
  f.wait(5);
  const job = f.flow();
  const files = [
    job.spec_file,
    job.result_file,
    job.result_file + '.status.json',
    job.progress_file,
    job.spec_file.replace('.spec.json', '.checkpoint.json'),
    job.spec_file.replace('.spec.json', '.trace.json'),
  ];
  const snapshot = () => files.map((file) => fs.readFileSync(file, 'utf8'));
  const original = snapshot();
  // Windows can open a directory for append. Inject I/O failures in the CLI process
  // so every platform exercises both pre-spawn and post-spawn rollback paths.
  const preload = path.join(f.cwd, 'fail-relaunch.mjs');
  fs.writeFileSync(
    preload,
    `
    import fs from 'node:fs';
    import path from 'node:path';
    const mode = process.env.INJECT_FAIL_MODE;
    const method = mode === 'state' ? 'writeFileSync' : 'openSync';
    const target = mode === 'state' ? 'state.json.tmp-' + process.pid : '${job.id}.log';
    const original = fs[method];
    fs[method] = (file, ...args) => {
      if (typeof file === 'string' && path.basename(file) === target) {
        throw new Error('Injected failure in ' + method);
      }
      return original(file, ...args);
    };
  `
  );
  for (const [flag, mode, method] of [
    ['--json', 'log', 'openSync'],
    ['--json', 'state', 'writeFileSync'],
    ['--foreground', 'state', 'writeFileSync'],
  ]) {
    const env = {
      ...f.env,
      INJECT_FAIL_MODE: mode,
      NODE_OPTIONS: '--import=' + pathToFileURL(preload).href,
    };
    const args = ['flow', 'continue', f.id, flag, '--prompt', 'retry', '--timeout', '30s'];
    const failure = runFlowCospan(args, { cwd: f.cwd, env });
    assert.equal(failure.code, 1, failure.stdout + failure.stderr);
    assert.ok(failure.stderr.includes('Injected failure in ' + method), failure.stderr);
    assert.deepEqual(f.flow(), job);
    assert.deepEqual(snapshot(), original);
    assert.match(f.run(5, 'result', f.id).stdout, /Need sign-off/);
  }
  assert.ok(
    !fs.readdirSync(path.dirname(job.spec_file)).some((name) => name.includes('.previous-'))
  );
});

test('retained flow logs count only new bytes during the next startup grace', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt);
    return refine(s, { evaluator: () => ({verdict: 'blocked', summary: 'Need sign-off'}) });
  `
  );
  f.wait(5);
  const previous = f.flow();
  fs.appendFileSync(previous.log_file, 'previous attempt\n');
  const log = fs.readFileSync(previous.log_file);
  const cwd = process.cwd();
  const home = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = f.env.COSPAN_HOME;
  try {
    process.chdir(f.cwd);
    // Claim a new foreground attempt and leave it at the startup gate for the clock check.
    continueFlow({ _: ['continue', f.id], foreground: true, prompt: 'retry' });
  } finally {
    process.chdir(cwd);
    if (home === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = home;
  }
  const current = f.flow();
  assert.equal(current.startup_log_offset, log.length);
  assert.deepEqual(fs.readFileSync(current.log_file), log);
  const cutoff = Date.parse(current.started_at) + STARTUP_GRACE_MS;
  const now = t.mock.method(Date, 'now', () => cutoff - 1);
  assert.equal(liveJobOutcome(current).status, 'running');
  now.mock.mockImplementation(() => cutoff);
  assert.equal(liveJobOutcome(current).reason, 'worker_startup_failed');
  fs.appendFileSync(current.log_file, 'current attempt\n');
  assert.equal(liveJobOutcome(current).status, 'running');
});
