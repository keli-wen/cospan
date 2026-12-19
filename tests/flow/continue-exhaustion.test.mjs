import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readFlowJson, startCheckpointFlow } from '../helpers/flow.mjs';

const exhaustedReview = `
  const s = await coder.run(prompt, {stage: 'dev'});
  const review = await refine(s, {
    stage: 'review', maxRounds: 0, evaluator: (_, {round}) => ({pass: round === 1}),
  });
`;

test('an unresolved review followed by a delivery report resumes at review', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt, { stage: 'dev' });
    const r = await refine(s, {
      stage: 'review', maxRounds: 0, evaluator: (_, {round}) => ({pass: round === 1}),
    });
    const report = await r.continue('report', {stage: 'deliver'});
    return {...report, blocked: !r.passed};
  `
  );
  f.wait(5);
  assert.match(f.resume(1).stderr, /exhausted/);
  f.resume(0, '--extra-rounds=1', '--wait');
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    ['dev', 'review:eval0', 'deliver', 'resume', 'review:fix1', 'review:eval1', 'deliver']
  );
  assert.deepEqual(
    f.checkpoint().steps.map((s) => s.stage),
    ['dev', 'review', 'deliver']
  );
});

test('a script error after an exhausted review retries the script without extra fixes', (t) => {
  const f = startCheckpointFlow(
    t,
    exhaustedReview +
      `
    if (!fs.existsSync('ready')) throw Error('interrupted before delivery');
    assert.equal(review.verdict, 'revise');
    return review.continue('deliver', {stage: 'deliver'});
  `
  );
  f.wait(3);
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'ok');
  f.resume(0, '--wait');
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    ['dev', 'review:eval0', 'resume', 'deliver']
  );
});

test('explicit extra rounds extend an exhausted review even after successful delivery', (t) => {
  const f = startCheckpointFlow(
    t,
    exhaustedReview +
      `
    return review.continue('deliver', {stage: 'deliver'});
  `
  );
  f.wait(0);
  assert.match(f.resume(1).stderr, /No halted/);
  f.resume(0, '--wait', '--extra-rounds', '1');
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    ['dev', 'review:eval0', 'deliver', 'resume', 'review:fix1', 'review:eval1', 'deliver']
  );
  assert.equal(f.checkpoint().steps[1].verdict, 'pass');
  assert.doesNotMatch(f.trace().summary.conclusion, /Flagged/);
});

test('continuing delivery retains unresolved review flags in trace and result', (t) => {
  const f = startCheckpointFlow(
    t,
    exhaustedReview +
      `
    const task = fs.existsSync('ready') ? 'deliver' : 'TRIGGER_STEP_FAIL';
    return review.continue(task, {stage: 'deliver'});
  `
  );
  f.wait(3);
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'ok');
  const result = f.resume(0, '--wait');
  assert.match(result.stdout, /Flagged: review \(REVISE\)\./);
  assert.match(f.trace().summary.conclusion, /Flagged: review \(REVISE\)\./);
  assert.doesNotMatch(f.trace().summary.conclusion, /deliver \(FAILED\)/);
  f.resume(0, '--from', 'deliver', '--wait');
  assert.match(f.run(0, 'flow', 'trace', f.id).stdout, /Flagged: review \(REVISE\)\./);
});

test('prompt alone reopens an exhausted review after delivery for one more fix', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run('PROSE_TASK', {stage: 'dev'});
    const r = await refine(s, {
      stage: 'review', evaluator: reviewer, criteria: 'PROSE_CRITERIA', maxRounds: 0,
    });
    return r.continue('deliver', {stage: 'deliver'});
  `
  );
  f.wait(0);
  const before = f.checkpoint().steps[1];
  assert.equal(before.verdict, 'revise');
  const decision = 'Include the rollback plan';
  f.resume(0, '--prompt', decision, '--wait');
  const review = f.checkpoint().steps[1];
  assert.equal(review.verdict, 'pass');
  assert.equal(review.rounds, 1);
  assert.equal(review.maxRounds, 1);
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    ['dev', 'review:eval0', 'deliver', 'override', 'review:fix1', 'review:eval1', 'deliver']
  );
  const jobs = f.jobs();
  const fix = jobs.find((j) => j.flow_stage === 'review:fix1');
  const confirm = jobs.find((j) => j.flow_stage === 'review:eval1');
  assert.equal(fix.continued_from, before.jobId);
  assert.equal(confirm.continued_from, before.evalJobId);
  for (const job of [fix, confirm])
    assert.ok(readFlowJson(job.spec_file).prompt.includes(decision));
  assert.match(f.resume(1, '--prompt', decision).stderr, /No halted/);
});
