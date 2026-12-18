import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startCheckpointFlow } from '../helpers/flow.mjs';

test('parallel synthesis replays structured data and fails closed on a shifted prefix', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const inspect = agent('agy', {schema: {type: 'object', required: ['ok']}});
    const s = await inspect.run('TRIGGER_SCHEMA_REPAIR', {stage: 'scope'});
    assert.equal(s.data.ok, true);
    const result = await synthesize('Analyze', {
      agents: [reviewer, coder], synthesizer: reviewer, stage: 'plan',
    });
    assert.deepEqual(result.proposals.map((p) => p.target), ['codex', 'agy']);
    if (!fs.existsSync('ready')) throw new Error('between stages');
    return coder.run('done', {stage: 'finish'});
  `
  );
  f.wait(3);
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'yes');
  f.resume(0, '--wait');
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'plan').length, 3);
  const before = f.jobs().length;
  const changed = fs.readFileSync(f.file, 'utf8').replace("stage: 'plan'", "stage: 'moved'");
  fs.writeFileSync(f.file, changed);
  const mismatch = f.resume(3, '--from', 'finish', '--foreground');
  assert.match(mismatch.stdout + mismatch.stderr, /Replay mismatch/);
  assert.equal(f.jobs().length, before);
  assert.match(f.resume(1).stderr, /hash changed/);
  f.resume(0, '--from', 'plan', '--wait');
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'scope').length, 2, 'only original repair');
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'moved').length, 3);
});

test('--from accepts the old name when the first stage is renamed', (t) => {
  const f = startCheckpointFlow(t, "return coder.run(prompt, {stage: 'before'});");
  f.wait(0);
  fs.writeFileSync(f.file, fs.readFileSync(f.file, 'utf8').replace("'before'", "'after'"));
  assert.match(f.resume(1, '--from', 'after').stderr, /Unknown --from/);
  f.resume(0, '--foreground', '--from', 'before');
  assert.deepEqual(
    f.checkpoint().steps.map((s) => s.stage),
    ['after']
  );
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    ['before', 'resume', 'after']
  );
  assert.match(f.resume(1).stderr, /No halted/);
});

test('retrying a parallel failure preserves the completed sibling review flag', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt, {stage: 'dev'});
    const ready = fs.existsSync('ready');
    const task = s.continue(ready ? 'retry' : 'TRIGGER_STEP_FAIL', {stage: 'publish'});
    if (fs.existsSync('skip-review')) return task;
    const [publish, review] = await Promise.allSettled([
      task,
      refine(s, { stage: 'review', maxRounds: 0, evaluator: () => {
        fs.appendFileSync('checks', 'x');
        return {pass: false, summary: 'Still needs changes'};
      }}),
    ]);
    if (publish.status === 'rejected') throw publish.reason;
    assert.equal(review.value.verdict, 'revise');
    return publish.value;
  `
  );
  f.wait(3);
  const before = f.checkpoint().steps;
  assert.equal(before[1].done, false);
  assert.equal(before[2].verdict, 'revise');
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'yes');
  const result = f.resume(0, '--wait', '--prompt', 'Retry publication');
  assert.deepEqual(f.checkpoint().steps[2], before[2]);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'checks'), 'utf8'), 'x');
  const trace = f.trace();
  assert.equal(trace.steps.filter((s) => s.stage === 'review:eval0').length, 1);
  assert.match(trace.summary.conclusion, /Flagged: review \(REVISE\)\.$/);
  assert.match(result.stdout, /Flagged: review \(REVISE\)\./);
  assert.match(f.run(0, 'flow', 'trace', f.id, '--markdown').stdout, /Flagged: review \(REVISE\)/);

  // An explicit cut discards the sibling even when the new branch never calls it.
  fs.writeFileSync(path.join(f.cwd, 'skip-review'), 'yes');
  f.resume(0, '--from', 'publish', '--wait');
  assert.doesNotMatch(f.trace().summary.conclusion, /Flagged/);
  assert.deepEqual(
    f.checkpoint().steps.map((s) => s.stage),
    ['dev', 'publish']
  );
});
