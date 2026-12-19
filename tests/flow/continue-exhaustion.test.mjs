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

test('halted exhausted review extends with extra rounds and then delivers', (t) => {
  const f = startCheckpointFlow(
    t,
    exhaustedReview +
      `
    if (!review.passed) return review;
    return review.continue('deliver', {stage: 'deliver'});
  `
  );
  f.wait(0);
  assert.match(f.resume(1).stderr, /exhausted/);
  f.resume(0, '--extra-rounds=1', '--wait');
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    ['dev', 'review:eval0', 'resume', 'review:fix1', 'review:eval1', 'deliver']
  );
  assert.deepEqual(
    f.checkpoint().steps.map((s) => s.stage),
    ['dev', 'review', 'deliver']
  );
  assert.equal(f.checkpoint().steps[1].verdict, 'pass');
  assert.doesNotMatch(f.trace().summary.conclusion, /Flagged/);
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
  const trace = f.trace();
  assert.deepEqual(
    trace.steps.map((s) => s.stage),
    ['dev', 'review:eval0', 'resume', 'deliver']
  );
  assert.equal(
    trace.steps.find((s) => s.stage === 'resume').resumeStage,
    'deliver',
    'resumed step binds to the next real stage instead of a phantom "flow" stage'
  );
});

test('continuing failed delivery retains unresolved review flags in trace and result', (t) => {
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
  assert.match(f.run(0, 'flow', 'trace', f.id).stdout, /Flagged: review \(REVISE\)\./);
});

test('prompt alone extends a halted exhausted review for one more fix', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run('PROSE_TASK', {stage: 'dev'});
    const r = await refine(s, {
      stage: 'review', evaluator: reviewer, criteria: 'PROSE_CRITERIA', maxRounds: 0,
    });
    if (!r.passed) return r;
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
    ['dev', 'review:eval0', 'override', 'review:fix1', 'review:eval1', 'deliver']
  );
  const jobs = f.jobs();
  const fix = jobs.find((j) => j.flow_stage === 'review:fix1');
  const confirm = jobs.find((j) => j.flow_stage === 'review:eval1');
  assert.equal(fix.continued_from, before.jobId);
  assert.equal(confirm.continued_from, before.evalJobId);
  for (const job of [fix, confirm])
    assert.ok(readFlowJson(job.spec_file).prompt.includes(decision));
  assert.match(f.resume(1, '--prompt', decision).stderr, /No halted or failed step/);
});

test('completed delivery never rewinds past deliver or misroutes to another refine stage', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt, {stage: 'dev'});
    const reviewed = await refine(s, {
      stage: 'review', maxRounds: 0, evaluator: () => ({pass: false, summary: 'Open blocker'}),
    });
    const simplified = await refine(reviewed, {
      stage: 'simplify', maxRounds: 0, allowBlocked: false,
      evaluator: () => ({pass: false, summary: 'Optional polish'}),
    });
    const delivered = await simplified.continue('deliver', {stage: 'deliver'});
    return {...delivered, blocked: !reviewed.passed};
  `
  );
  f.wait(5);
  assert.match(f.resume(1, '--prompt', 'Adjudicate review').stderr, /No halted or failed step/);
  assert.match(f.resume(1, '--extra-rounds', '1').stderr, /No halted or failed step/);
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'deliver').length, 1);
});
