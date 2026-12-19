import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { callTool } from '../../src/mcp/tools.mjs';
import { BIN, startCheckpointFlow } from '../helpers/flow.mjs';

test('parallel synthesis replays structured data and keeps trace clean on mismatch', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const inspect = agent('agy', {schema: {type: 'object', required: ['ok']}});
    const s = await inspect.run('TRIGGER_SCHEMA_REPAIR', {stage: 'scope'});
    assert.equal(s.data.ok, true);
    const stageName = fs.existsSync('drift') ? 'moved' : 'plan';
    const result = await synthesize('Analyze', {
      agents: [reviewer, coder], synthesizer: reviewer, stage: stageName,
    });
    assert.deepEqual(result.proposals.map((p) => p.target), ['codex', 'agy']);
    if (!fs.existsSync('ready')) throw new Error('between stages');
    return coder.run('done', {stage: 'finish'});
  `
  );
  f.wait(3);
  const beforeSteps = f.trace().steps;
  fs.writeFileSync(path.join(f.cwd, 'drift'), 'yes');
  const mismatch = f.resume(3, '--foreground');
  assert.match(mismatch.stdout + mismatch.stderr, /Replay mismatch.*Start a new flow/);
  assert.deepEqual(
    f.trace().steps,
    beforeSteps,
    'failed pre-boundary replay must not append a bogus resume event'
  );
  fs.unlinkSync(path.join(f.cwd, 'drift'));
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'yes');
  f.resume(0, '--wait');
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'plan').length, 3);
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'scope').length, 2, 'only original repair');
});

test('retrying a parallel failure preserves the completed sibling review flag', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const s = await coder.run(prompt, {stage: 'dev'});
    const ready = fs.existsSync('ready');
    const task = s.continue(ready ? 'retry' : 'TRIGGER_STEP_FAIL', {stage: 'publish'});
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
});

test('MCP cospan_flow continue ignores empty optional fields cleanly', async (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const task = fs.existsSync('ready') ? 'PROSE_TASK' : 'TRIGGER_STEP_FAIL';
    return coder.run(task, {stage: 'dev'});
  `
  );
  f.wait(3);
  fs.writeFileSync(path.join(f.cwd, 'ready'), 'yes');
  const launched = await callTool(
    BIN,
    'cospan_flow',
    { cwd: f.cwd, continue: f.id, prompt: '', timeout: null, extra_rounds: null },
    { env: f.env }
  );
  assert.equal(launched.isError, false, JSON.stringify(launched));
  assert.equal(JSON.parse(launched.content[0].text).flow_id, f.id);
  f.wait(0);
});
