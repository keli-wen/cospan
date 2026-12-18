import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { workspaceTrajectoryDir } from '../../src/runtime/targets/config.mjs';
import { loadTrajectoryJobs } from '../../src/runtime/jobs/store.mjs';
import { callTool } from '../../src/mcp/tools.mjs';
import { BIN, FAKE_FLOW_CLI, makeTempGitRepo, rmFlowDir, runFlowCospan } from '../helpers/flow.mjs';
import { FAKE_FILES } from '../helpers/paths.mjs';

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function fixture(t, body) {
  const cwd = makeTempGitRepo();
  const home = cwd + '-cospan-cfg';
  const file = path.join(cwd, 'flow.mjs');
  fs.writeFileSync(
    file,
    `
    import { agent, refine, synthesize } from 'cospan/flow';
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    const coder = agent('agy');
    const reviewer = agent('codex', { readonly: true });
    export default async ({ prompt, flowId, trace }) => {
      ${body}
    };
  `
  );
  const env = {
    COSPAN_BIN: BIN,
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_FLOW_ID: '',
    COSPAN_PARENT_JOB_ID: '',
    AGY_BIN: FAKE_FLOW_CLI,
    CODEX_BIN: FAKE_FLOW_CLI,
    CLAUDE_BIN: FAKE_FILES.claude,
    DSH_BIN: FAKE_FILES.dsh,
    GROK_BIN: FAKE_FILES.grok,
  };
  t.after(() => {
    rmFlowDir(cwd);
    rmFlowDir(home);
  });
  const run = (code, ...args) => {
    const r = runFlowCospan(args, { cwd, env });
    assert.equal(r.code, code, r.stderr + r.stdout);
    return r;
  };
  const launch = run(0, 'flow', file, '--restricted', '--json', '--prompt', 'CODER_DEV_TASK');
  const id = JSON.parse(launch.stdout).flow_id;
  const dir = path.join(home, 'trajectories', path.basename(workspaceTrajectoryDir(cwd)));
  const jobs = () => loadTrajectoryJobs(dir, { strict: true });
  const flow = () => jobs().find((j) => j.id === id);
  return {
    cwd,
    env,
    file,
    id,
    run,
    jobs,
    flow,
    wait: (code) => run(code, 'wait', id, '--timeout', '60s'),
    resume: (code, ...args) => run(code, 'flow', 'continue', id, ...args),
    checkpoint: () => read(flow().spec_file.replace('.spec.json', '.checkpoint.json')),
    trace: () => JSON.parse(run(0, 'flow', 'trace', id, '--json').stdout),
  };
}

test('blocked flow replays completed steps and confirms an override in both sessions', (t) => {
  const f = fixture(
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
  const prompt = read(first.spec_file).prompt;
  assert.match(prompt, /P0, BLOCKER, security and data-loss/);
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
  assert.ok(read(fix.spec_file).prompt.includes('Requires human decision'));
  for (const j of [fix, confirm]) assert.ok(read(j.spec_file).prompt.includes(guidance));
  assert.ok(!read(turn('deliver').spec_file).prompt.includes(guidance));
  assert.equal(f.flow().reason, undefined);
  assert.equal(f.flow().timeout, '60s');
  assert.match(f.resume(1).stderr, /No halted/);
  const manual = f.run(0, 'continue', '--id', fix.id, '--prompt', 'follow up', '--json');
  const child = JSON.parse(manual.stdout);
  f.run(0, 'wait', child.job_id, '--timeout', '60s');
  const standalone = f.jobs().find((j) => j.id === child.job_id);
  assert.equal(standalone.origin_flow_id, f.id);
  assert.equal(standalone.flow_id, undefined);
  assert.equal(read(standalone.spec_file).origin_flow_id, f.id);
});

test('exhausted review gets exactly one additional round via MCP, then delivers', async (t) => {
  const f = fixture(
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

test('retry failed step, preserve repeated stage ordinals, enforce drift boundary', (t) => {
  const f = fixture(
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
  assert.match(read(last.spec_file).prompt, /retry safely/);
  fs.appendFileSync(f.file, '\n// edited\n');
  assert.match(f.resume(1).stderr, /hash changed.*--from/);
  assert.match(f.resume(1, '--from', 'missing').stderr, /Unknown --from/);
  f.resume(0, '--from', 'publish', '--foreground');
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'draft').length, 2);
  assert.equal(f.jobs().filter((j) => j.flow_stage === 'publish').length, 3);
  assert.match(f.resume(1).stderr, /No halted/);
});

test('JS evaluator failure after a fix does not repeat that fix or previous evaluations', (t) => {
  const f = fixture(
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

test('allowBlocked rejects invalid options and blocked JS and LLM verdicts', (t) => {
  const f = fixture(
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

test('a second interruption preserves adjudication and a passed override stays replayable', (t) => {
  const f = fixture(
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

test('parallel synthesis replays structured data and fails closed on a shifted prefix', (t) => {
  const f = fixture(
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

test('an unresolved review followed by a delivery report resumes at review', (t) => {
  const f = fixture(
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

test('failed relaunch keeps the original spec, result, status and checkpoint intact', (t) => {
  const f = fixture(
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
  // A directory in place of the worker log fails even when running as an administrator.
  fs.renameSync(job.log_file, job.log_file + '.saved');
  fs.mkdirSync(job.log_file);
  const failure = f.resume(1, '--json', '--prompt', 'retry', '--timeout', '30s');
  assert.match(failure.stderr, /EISDIR|EPERM|EACCES/);
  assert.deepEqual(f.flow(), job);
  assert.deepEqual(snapshot(), original);
  assert.match(f.run(5, 'result', f.id).stdout, /Need sign-off/);

  // Fail the final state write after the mutator has staged the new spec.
  const preload = path.join(f.cwd, 'block-write.mjs');
  const state = path.join(path.dirname(job.spec_file), '..', 'state.json');
  fs.writeFileSync(
    preload,
    `
    import fs from 'node:fs';
    fs.mkdirSync(${JSON.stringify(state)} + '.tmp-' + process.pid);
  `
  );
  const blocked = runFlowCospan(['flow', 'continue', f.id, '--foreground', '--prompt', 'again'], {
    cwd: f.cwd,
    env: { ...f.env, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href },
  });
  assert.equal(blocked.code, 1);
  assert.match(blocked.stderr, /state\.json\.tmp-/);
  assert.deepEqual(f.flow(), job);
  assert.deepEqual(snapshot(), original);
  assert.ok(
    !fs.readdirSync(path.dirname(job.spec_file)).some((name) => name.includes('.previous-'))
  );
});

const exhaustedReview = `
  const s = await coder.run(prompt, {stage: 'dev'});
  const review = await refine(s, {
    stage: 'review', maxRounds: 0, evaluator: (_, {round}) => ({pass: round === 1}),
  });
`;

test('a script error after an exhausted review retries the script without extra fixes', (t) => {
  const f = fixture(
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
  const f = fixture(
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

test('--from accepts the old name when the first stage is renamed', (t) => {
  const f = fixture(t, "return coder.run(prompt, {stage: 'before'});");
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

test('continuing delivery retains unresolved review flags in trace and result', (t) => {
  const f = fixture(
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
  const f = fixture(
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
  for (const job of [fix, confirm]) assert.ok(read(job.spec_file).prompt.includes(decision));
  assert.match(f.resume(1, '--prompt', decision).stderr, /No halted/);
});

test('retrying a parallel failure preserves the completed sibling review flag', (t) => {
  const f = fixture(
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
