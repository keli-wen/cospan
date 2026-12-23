import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { callTool } from '../../src/mcp/tools.mjs';
import { BIN, readFlowJson, startCheckpointFlow } from '../helpers/flow.mjs';

test('blocked flow replays completed steps and confirms an override in both sessions', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const dev = await coder.run(prompt, { stage: 'dev' });
    assert.equal(prompt, 'CODER_DEV_TASK');
    assert(dev.touches('src/*.js') && dev.diff.includes('feat-v0'));
    const clean = await refine(dev, {
      stage: 'simplify', evaluator: reviewer, criteria: 'PASS_IMMEDIATELY', allowBlocked: false,
    });
    const reviewed = await refine(clean, {
      stage: 'review', evaluator: reviewer, criteria: 'BLOCK_IMMEDIATELY',
    });
    if (reviewed.blocked) return reviewed;
    assert.equal(reviewed.rounds, 1);
    assert.equal(reviewed.evaluations[0].verdict, 'blocked');
    assert.equal(reviewed.verdict, 'pass');
    return reviewed.continue('OPEN_PR_STEP', { stage: 'deliver' });
  `
  );
  f.wait(5);
  const original = f.trace();
  const { steps, sourceHash } = f.checkpoint();
  assert.equal(sourceHash, createHash('sha256').update(fs.readFileSync(f.file)).digest('hex'));
  const [dev, simplify, review] = steps;
  assert.equal(simplify.verdict, 'pass');
  assert.equal(review.verdict, 'blocked');
  assert.equal(review.jobId, dev.jobId);
  assert.equal(review.evalJobId, original.steps.at(-1).jobId);
  assert.equal(review.rounds, 0);
  const first = f.jobs().find((j) => j.id === simplify.evalJobId);
  const prompt = readFlowJson(first.spec_file).prompt;
  assert.match(prompt, /Evaluate the deliverable against the Criteria below/);
  assert.match(prompt, /optional suggestions do not block pass/);
  assert.doesNotMatch(prompt, /ALL code or test defects|P0, BLOCKER, security/);
  assert.match(prompt, /"enum":\s*\[\s*"pass",\s*"revise"\s*\]/);
  assert.doesNotMatch(prompt, /"blocked"/);
  const guidance = 'Use option B and retain the audit log';
  const guideFile = path.join(f.cwd, 'guide.txt');
  fs.writeFileSync(guideFile, guidance);
  const result = f.resume(0, '--wait', '--prompt-file', guideFile, '--timeout', '60s');
  assert.match(result.stdout, /Opened PR .*resumed=true/);
  const trace = f.trace();
  assert.equal(trace.startedAt, original.startedAt);
  assert.deepEqual(trace.steps.slice(0, 3), original.steps);
  assert.deepEqual(
    trace.steps.map((s) => s.stage),
    ['dev', 'simplify:eval0', 'review:eval0', 'override', 'review:fix1', 'review:eval1', 'deliver']
  );
  assert.ok(!JSON.stringify(trace).includes(guidance));
  const profile = f.run(0, 'flow', 'trace', f.id).stdout;
  assert.match(profile, /BLOCKED[\s\S]*override[\s\S]*PASS[\s\S]*deliver/);
  const jobs = f.jobs();
  assert.equal(jobs.length, 7);
  assert.ok(jobs.every((j) => j.flow_id === f.id && j.permissions === 'restricted'));
  const turn = (stage) => jobs.find((j) => j.flow_stage === stage);
  const fix = turn('review:fix1');
  const confirm = turn('review:eval1');
  assert.equal(fix.continued_from, dev.jobId);
  assert.equal(confirm.continued_from, review.evalJobId);
  assert.equal(confirm.conversation_id, turn('review:eval0').conversation_id);
  assert.equal(turn('deliver').conversation_id, dev.sessionId);
  assert.ok(readFlowJson(fix.spec_file).prompt.includes('Requires human decision'));
  for (const j of [fix, confirm]) assert.ok(readFlowJson(j.spec_file).prompt.includes(guidance));
  assert.ok(!readFlowJson(turn('deliver').spec_file).prompt.includes(guidance));
  assert.equal(f.flow().reason, undefined);
  assert.equal(f.flow().timeout, '60s');
  assert.match(f.resume(1).stderr, /No halted or failed step/);
  const manual = f.run(0, 'continue', '--id', fix.id, '--prompt', 'follow up', '--json');
  const child = JSON.parse(manual.stdout);
  f.run(0, 'wait', child.job_id, '--timeout', '60s');
  const standalone = f.jobs().find((j) => j.id === child.job_id);
  assert.equal(standalone.origin_flow_id, f.id);
  assert.equal(standalone.flow_id, undefined);
  assert.equal(readFlowJson(standalone.spec_file).origin_flow_id, f.id);
});

test('exhausted review gets exactly one additional round via MCP, then delivers', async (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt);
    const r = await refine(s, {
      stage: 'review', evaluator: reviewer, criteria: 'TWO_FIX_CRITERIA', maxRounds: 1,
    });
    if (!r.passed) return r;
    assert.deepEqual(r.evaluations.map((e) => e.round), [0, 1, 2]);
    return r.continue('OPEN_PR_STEP', { stage: 'deliver' });
  `
  );
  assert.match(f.wait(0).stdout, /REVISE in 1 fix/);
  assert.match(f.resume(1, '--extra-rounds', '1.5').stderr, /positive integer/);
  const result = await callTool(
    BIN,
    'cospan_flow',
    {
      cwd: f.cwd,
      continue: f.id,
      extra_rounds: 1,
    },
    { env: f.env }
  );
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.equal(JSON.parse(result.content[0].text).flow_id, f.id);
  assert.match(f.wait(0).stdout, /Opened PR/);
  assert.deepEqual(
    f.trace().steps.map((s) => s.stage),
    [
      'agent',
      'review:eval0',
      'review:fix1',
      'review:eval1',
      'resume',
      'review:fix2',
      'review:eval2',
      'deliver',
    ]
  );
  assert.equal(f.checkpoint().steps[1].rounds, 2);
});

test('allowBlocked rejects invalid options and blocked JS and LLM verdicts', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt);
    const evaluator = () => ({verdict: 'blocked'});
    await assert.rejects(refine(s, { evaluator, allowBlocked: 1 }), /boolean/);
    await assert.rejects(refine(s, { evaluator, allowBlocked: false }), /invalid verdict/);
    return refine(s, { evaluator: reviewer, criteria: 'BLOCK_IMMEDIATELY', allowBlocked: false });
  `
  );
  const result = f.wait(3);
  assert.match(result.stdout + result.stderr, /Structured output validation failed/);
});
