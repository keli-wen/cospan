import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFlowJson, runFlowCospan, startCheckpointFlow } from '../helpers/flow.mjs';

test('retry failed step, preserve repeated stage ordinals, enforce drift boundary', (t) => {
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
  assert.match(f.resume(1, '--from', 'draft').stderr, /still running/);
  f.wait(0);
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    ['draft', 'draft', 'publish', 'override', 'publish']
  );
  const last = f.jobs().at(-1);
  assert.match(readFlowJson(last.spec_file).prompt, /retry safely/);
  fs.appendFileSync(f.file, '\n// edited\n');
  assert.match(f.resume(1).stderr, /hash changed.*--from/);
  assert.match(f.resume(1, '--from', 'missing').stderr, /Unknown --from/);
  f.resume(0, '--from', 'publish', '--foreground');
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'draft').length, 2);
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'publish').length, 3);
  assert.match(f.resume(1).stderr, /No halted/);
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
    return r.continue('OPEN_PR_STEP', { stage: 'deliver' });
  `
  );
  f.wait(5);
  f.resume(3, '--prompt', 'Keep both', '--foreground');
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'yes');
  f.resume(0, '--wait');
  f.resume(0, '--from', 'deliver', '--wait');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'seen'), 'utf8'), '011');
  assert.deepEqual(
    f
      .jobs()
      .filter((j) => j.target !== 'flow')
      .map((j) => j.flow_stage),
    ['dev', 'review:fix1', 'deliver', 'deliver']
  );
});

test('failed relaunch keeps the original spec, result, status and checkpoint intact', (t) => {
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
  // Windows can open a directory for append. Inject the two I/O failures in the CLI
  // process so every platform exercises the same rollback paths.
  const preload = path.join(f.cwd, 'fail-relaunch.mjs');
  fs.writeFileSync(
    preload,
    `
    import fs from 'node:fs';
    import path from 'node:path';
    const state = process.argv.includes('--foreground');
    const method = state ? 'writeFileSync' : 'openSync';
    const target = state ? 'state.json.tmp-' + process.pid : '${job.id}.log';
    const original = fs[method];
    fs[method] = (file, ...args) => {
      if (typeof file === 'string' && path.basename(file) === target) {
        throw new Error('Injected failure in ' + method);
      }
      return original(file, ...args);
    };
  `
  );
  const env = { ...f.env, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href };
  for (const [flag, method] of [
    ['--json', 'openSync'],
    ['--foreground', 'writeFileSync'],
  ]) {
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
