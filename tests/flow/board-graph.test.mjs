import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { readFlowGraph, scanFlowPlan } from '../../src/runtime/flow/board-graph.mjs';
import { ROOT_DIR } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

const DEV_FLOW = `import { agent, refine } from 'cospan/flow';
const coder = agent('codex/gpt-6.2-astra', { effort: 'xhigh', role: 'coder' });
const reviewer = agent('codex/gpt-6.2-sol', { effort: 'high', readonly: true, role: 'reviewer' });
export default async ({ prompt }) => {
  // refine(fake, { stage: 'commented-out' }) must be ignored
  let s = await coder.run(prompt, { stage: 'dev' });
  s = await refine(s, { evaluator: reviewer, maxRounds: 3, stage: 'review' });
  return s.continue(\`ship it \${prompt}\`, { stage: 'deliver' });
};`;

const MIXED_FLOW = `import { agent, orchestrate, synthesize } from 'cospan/flow';
const lead = agent('claude/opus', { role: 'lead' });
const api = agent('codex/gpt-6.2-astra');
const ui = agent('agy/gemini-4-neon');
const a = agent('grok/build');
const b = agent('dsh/pro');
export default async ({ prompt }) => {
  const [x, y] = await Promise.all([
    api.run(prompt, { stage: 'probe-api' }),
    ui.run(prompt, { stage: 'probe-ui' }),
  ]);
  const plan = await synthesize(x.text + y.text, {
    agents: [a, b],
    synthesizer: lead,
    stage: 'design',
  });
  return orchestrate(plan.text, { lead, workers: { api, ui }, stage: 'build' });
};`;

const ORCH_CHAIN_FLOW = `import { agent, orchestrate, refine } from 'cospan/flow';
const lead = agent('agy/gemini-4-neon', { effort: 'high', role: 'lead' });
const auditor = agent('codex/gpt-6.2-sol', { effort: 'high', readonly: true });
const worker = agent('claude/opus');
export default async ({ prompt }) => {
  let s = await orchestrate(prompt, { lead, workers: { worker }, stage: 'implement' });
  s = await refine(s, { evaluator: auditor, maxRounds: 2, stage: 'review' });
  return s.continue('verify gates', { stage: 'verify' });
};`;

test('scanFlowPlan reads stages, rounds, sessions, parallel tiers and never throws', () => {
  const dev = scanFlowPlan(DEV_FLOW);
  assert.deepEqual(
    dev.map((tier) => tier.map((s) => `${s.name}:${s.kind}`)),
    [['dev:run'], ['review:refine'], ['deliver:continue']]
  );
  assert.equal(dev[0][0].agent.model, 'gpt-6.2-astra');
  assert.equal(dev[0][0].agent.effort, 'xhigh');
  assert.equal(dev[1][0].max, 3);
  assert.equal(dev[1][0].evaluator.role, 'reviewer');
  assert.equal(dev[1][0].fixer.model, 'gpt-6.2-astra');
  assert.equal(dev[2][0].from, 'dev');

  const mixed = scanFlowPlan(MIXED_FLOW);
  assert.deepEqual(
    mixed.map((tier) => tier.map((s) => s.name)),
    [['probe-api', 'probe-ui'], ['design'], ['build']]
  );
  assert.deepEqual(
    mixed[1][0].analysts.map((x) => x.target),
    ['grok', 'dsh']
  );
  assert.equal(mixed[1][0].synthesizer.target, 'claude');
  assert.deepEqual(
    mixed[2][0].roster.map((w) => `${w.name}:${w.agent.target}`),
    ['api:codex', 'ui:agy']
  );
  assert.equal(mixed[2][0].lead.role, 'lead');

  // orchestrate() returns a resumable lead Session that flows into refine() and .continue().
  const chain = scanFlowPlan(ORCH_CHAIN_FLOW);
  assert.equal(chain[1][0].fixer.target, 'agy');
  assert.equal(chain[1][0].fixer.model, 'gemini-4-neon');
  assert.equal(chain[1][0].from, 'implement');
  assert.equal(chain[2][0].from, 'implement');
  assert.equal(chain[2][0].agent.model, 'gemini-4-neon');
  assert.equal(dev[1][0].from, 'dev');

  for (const junk of ['', null, 'not js {{{ `', 'refine(', 'agent("x").run(']) {
    assert.doesNotThrow(() => scanFlowPlan(junk));
  }
  assert.equal(scanFlowPlan('export default () => 1;'), null);
});

test('scanFlowPlan extracts env-fallback string options without misreading non-fallbacks', () => {
  const source = `import { agent, refine } from 'cospan/flow';
const coder = agent(
  process.env.COSPAN_DEV_BACKEND_CODER || process.env.COSPAN_DEV_CODER || 'codex/gpt-6.2-sol',
  {
    effort: process.env.COSPAN_DEV_BACKEND_EFFORT || 'high',
    role: process.env.COSPAN_DEV_ROLE || 'coder',
  }
);
const paren = agent('agy/gemini-4-neon', {
  effort: (process.env.EFFORT || 'xhigh'),
  role: 'reviewer',
  readonly: true,
});
const dynamicOnly = agent('claude/opus', {
  effort: process.env.DYNAMIC_EFFORT,
  role: process.env.DYNAMIC_ROLE,
  readonly: process.env.RO || true,
});
const nonFallback = agent(process.env['CODER_SPEC'], {
  effort: process.env['EFFORT'],
  role: getRole('coder'),
  readonly: 'yes',
});
const nonString = agent('dsh/pro', {
  effort: 123,
  role: '',
  readonly: true,
});
export default async ({ prompt }) => {
  let s = await coder.run(prompt, { stage: 'dev' });
  s = await refine(s, { evaluator: paren, maxRounds: 2, stage: 'review' });
  await dynamicOnly.run(prompt, { stage: 'dyn' });
  await nonFallback.run(prompt, { stage: 'nf' });
  await nonString.run(prompt, { stage: 'ns' });
  return s.continue(prompt, { stage: 'deliver' });
};`;
  const plan = scanFlowPlan(source);
  const byName = new Map(plan.flat().map((s) => [s.name, s]));
  assert.deepEqual(byName.get('dev').agent, {
    target: 'codex',
    model: 'gpt-6.2-sol',
    role: 'coder',
    effort: 'high',
    readonly: false,
  });
  assert.deepEqual(byName.get('review').evaluator, {
    target: 'agy',
    model: 'gemini-4-neon',
    role: 'reviewer',
    effort: 'xhigh',
    readonly: true,
  });
  assert.equal(byName.get('review').from, 'dev');
  assert.deepEqual(byName.get('dyn').agent, {
    target: 'claude',
    model: 'opus',
    role: null,
    effort: null,
    readonly: false,
  });
  assert.deepEqual(byName.get('nf').agent, {
    target: null,
    model: null,
    role: null,
    effort: null,
    readonly: false,
  });
  assert.deepEqual(byName.get('ns').agent, {
    target: 'dsh',
    model: 'pro',
    role: null,
    effort: null,
    readonly: true,
  });
});

test('flow view resolves observed session origin agent for run and orchestrate chains', () => {
  const FV = loadFlowView();
  const Lzh = FV.STRINGS.zh;
  const flow = { id: 'flow-s', target: 'flow', model: 'dev', status: 'running', started_at: at(0) };
  const devPlan = scanFlowPlan(DEV_FLOW);
  const emptyModel = FV.buildFlowModel(flow, [], { plan: devPlan, steps: [] });
  assert.equal(FV.sessionOriginAgent(emptyModel, 'dev'), null);
  assert.equal(FV.sessionOriginAgent(emptyModel, null), null);

  // Uses the final attempt of the origin row and preserves live null effort verbatim.
  const devJobs = [
    {
      id: 'dev-1',
      target: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      status: 'error',
      flow_id: 'flow-s',
      parent_job_id: 'flow-s',
      flow_stage: 'dev',
      flow_role: 'coder',
      started_at: at(1),
      finished_at: at(5),
    },
    {
      id: 'dev-2',
      target: 'codex',
      model: 'gpt-6.3-astra',
      effort: null,
      status: 'done',
      flow_id: 'flow-s',
      parent_job_id: 'flow-s',
      flow_stage: 'dev',
      flow_role: 'coder',
      restarted_from: 'dev-1',
      started_at: at(6),
      finished_at: at(10),
    },
  ];
  const devModel = FV.buildFlowModel(flow, devJobs, { plan: devPlan, steps: [] });
  assert.deepEqual(plain(FV.sessionOriginAgent(devModel, 'dev')), {
    target: 'codex',
    model: 'gpt-6.3-astra',
    effort: null,
  });
  assert.equal(FV.stageSummary(devModel, devModel.tiers[2].stages[0], Lzh), '续接 dev 编码 的会话');

  // Live overridden role takes precedence over static fallback role in continue summaries.
  const overriddenRoleModel = FV.buildFlowModel(flow, [{ ...devJobs[1], flow_role: 'architect' }], {
    plan: devPlan,
    steps: [],
  });
  assert.equal(
    FV.stageSummary(overriddenRoleModel, overriddenRoleModel.tiers[2].stages[0], Lzh),
    '续接 dev architect 的会话'
  );

  // Dynamic/missing static role falls back to observed non-target role without leaking target name.
  const noRolePlan = [
    [{ name: 'dev', kind: 'run', agent: null }],
    [{ name: 'deliver', kind: 'continue', agent: null, from: 'dev' }],
  ];
  const codedModel = FV.buildFlowModel(flow, [devJobs[1]], { plan: noRolePlan, steps: [] });
  assert.equal(
    FV.stageSummary(codedModel, codedModel.tiers[1].stages[0], Lzh),
    '续接 dev 编码 的会话'
  );
  const targetRoleModel = FV.buildFlowModel(flow, [{ ...devJobs[1], flow_role: 'codex' }], {
    plan: noRolePlan,
    steps: [],
  });
  assert.equal(
    FV.stageSummary(targetRoleModel, targetRoleModel.tiers[1].stages[0], Lzh),
    '续接 dev 的会话'
  );

  // Trace-only resume/override events on an origin stage never shadow the latest real session job.
  const resumedModel = FV.buildFlowModel(flow, devJobs, {
    plan: devPlan,
    steps: [
      { stage: 'resume', role: 'host', target: 'host', resume_stage: 'dev', started_at: at(12) },
    ],
  });
  assert.deepEqual(plain(FV.sessionOriginAgent(resumedModel, 'dev')), {
    target: 'codex',
    model: 'gpt-6.3-astra',
    effort: null,
  });
});

test('flow view selects only the lead job for orchestrate session origins', () => {
  const FV = loadFlowView();
  const Lzh = FV.STRINGS.zh;
  const flow = { id: 'flow-s', target: 'flow', model: 'dev', status: 'running', started_at: at(0) };
  const orchPlan = scanFlowPlan(ORCH_CHAIN_FLOW);
  const workerOnly = [
    {
      id: 'w-1',
      target: 'claude',
      model: 'opus',
      effort: 'low',
      status: 'done',
      flow_id: 'flow-s',
      parent_job_id: 'flow-s',
      flow_stage: 'implement',
      flow_role: 'worker',
      started_at: at(2),
    },
  ];
  const workerOnlyModel = FV.buildFlowModel(flow, workerOnly, { plan: orchPlan, steps: [] });
  assert.equal(FV.sessionOriginAgent(workerOnlyModel, 'implement'), null);

  const orchJobs = [
    {
      id: 'lead-1',
      target: 'agy',
      model: 'gemini-helium',
      effort: 'xhigh',
      status: 'done',
      flow_id: 'flow-s',
      parent_job_id: 'flow-s',
      flow_stage: 'implement',
      flow_role: 'lead',
      started_at: at(1),
    },
    { ...workerOnly[0], parent_job_id: 'lead-1' },
  ];
  const orchModel = FV.buildFlowModel(flow, orchJobs, { plan: orchPlan, steps: [] });
  assert.deepEqual(plain(FV.sessionOriginAgent(orchModel, 'implement')), {
    target: 'agy',
    model: 'gemini-helium',
    effort: 'xhigh',
  });
  assert.equal(
    FV.stageSummary(orchModel, orchModel.tiers[2].stages[0], Lzh),
    '续接 implement 主控 的会话'
  );
});

test('readFlowGraph pairs the flow file plan with bounded trace steps', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-board-graph-'));
  try {
    const flowFile = path.join(dir, 'flow.mjs');
    const specFile = path.join(dir, 'flow-1.spec.json');
    fs.writeFileSync(flowFile, DEV_FLOW);
    const steps = Array.from({ length: 130 }, (_, i) => ({
      stage: i === 129 ? 'review:eval0' : 'dev',
      role: 'reviewer',
      jobId: `job-${i}`,
      status: 'done',
      verdict: i === 129 ? 'blocked' : null,
      summary: 'x'.repeat(400),
    }));
    fs.writeFileSync(path.join(dir, 'flow-1.trace.json'), JSON.stringify({ steps }));
    const job = { id: 'flow-1', target: 'flow', model: 'dev', spec_file: specFile };

    const graph = readFlowGraph({ job, spec: { flow_name: 'dev', flow_file: flowFile } });
    assert.equal(graph.name, 'dev');
    assert.equal(graph.plan.length, 3);
    assert.equal(graph.steps.length, 120);
    const last = graph.steps.at(-1);
    assert.equal(last.job_id, 'job-129');
    assert.equal(last.verdict, 'blocked');
    assert.ok(last.summary.length <= 280);

    // An edited flow file is re-scanned instead of served from the cache.
    fs.writeFileSync(flowFile, MIXED_FLOW);
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(flowFile, later, later);
    const again = readFlowGraph({ job, spec: { flow_file: flowFile } });
    assert.equal(again.plan[0].length, 2);

    const missing = readFlowGraph({ job: { id: 'flow-2', model: 'x' }, spec: null });
    assert.deepEqual(missing, { name: 'x', plan: null, steps: [] });
  } finally {
    rmTree(dir);
  }
});

// Values built inside the vm realm carry foreign prototypes; compare their plain JSON shape.
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadFlowView() {
  const sandbox = {};
  const src = fs.readFileSync(path.join(ROOT_DIR, 'web', 'cospan-flow-view.js'), 'utf8');
  vm.runInNewContext(src, sandbox);
  return sandbox.CospanFlowView;
}

const at = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();

test('flow view groups children under their flow and models refine rounds', () => {
  const FV = loadFlowView();
  const L = FV.STRINGS.zh;
  const flow = {
    id: 'flow-a',
    target: 'flow',
    model: 'dev',
    status: 'attention',
    started_at: at(0),
  };
  const kid = (id, stage, role, s, extra = {}) => ({
    id,
    target: 'codex',
    status: 'done',
    flow_id: 'flow-a',
    flow_stage: stage,
    flow_role: role,
    parent_job_id: 'flow-a',
    started_at: at(s),
    ...extra,
  });
  const kids = [
    kid('k1', 'dev', 'coder', 1),
    kid('k2', 'review:eval0', 'reviewer', 10),
    kid('k3', 'review:fix1', 'coder', 20),
    kid('k4', 'review:eval1', 'reviewer', 30),
  ];
  const solo = { id: 'solo', target: 'agy', status: 'running', started_at: at(5) };
  const orphan = kid('o1', 'dev', 'coder', 50, {
    flow_id: 'flow-gone',
    parent_job_id: 'flow-gone',
  });

  const { top, kidsByFlow } = FV.groupBoardJobs([solo, ...kids, flow, orphan]);
  // Newest first, never re-sorted by status; children hidden; orphans get a placeholder flow.
  assert.deepEqual(plain(top.map((j) => j.id)), ['flow-gone', 'solo', 'flow-a']);
  assert.equal(top[0].placeholder, true);
  assert.equal(kidsByFlow.get('flow-a').length, 4);

  const plan = scanFlowPlan(DEV_FLOW);
  const model = FV.buildFlowModel(flow, kidsByFlow.get('flow-a'), { plan, steps: [] });
  const review = model.tiers[1].stages[0];
  assert.equal(review.kind, 'refine');
  assert.deepEqual(plain(review.rows.map((r) => FV.jobLabel(r.job, L))), [
    '初检',
    '修复 1',
    '复检 1',
  ]);
  assert.equal(model.tiers[2].stages[0].state, 'skipped');
  // Without trace verdicts, the last evaluation of an attention flow is the blocker.
  assert.equal(model.blocked.id, 'k4');
  assert.deepEqual(plain(FV.flowPosition(model, L, '1:00')), {
    text: '在 review 复检 1 阻塞',
    alert: true,
  });

  const running = { ...flow, status: 'running' };
  const live = [
    ...kids.slice(0, 3),
    kid('k4', 'review:eval1', 'reviewer', 30, { status: 'running' }),
  ];
  const liveModel = FV.buildFlowModel(running, live, { plan, steps: [] });
  assert.equal(FV.flowPosition(liveModel, L, '').text, '正在 review 复检 1');
});

test('orchestrate keeps concurrent same-template workers distinct and preserves errors', () => {
  const FV = loadFlowView();
  const Lzh = FV.STRINGS.zh;
  const Len = FV.STRINGS.en;
  const flow = {
    id: 'flow-orch',
    target: 'flow',
    model: 'migrate',
    status: 'done',
    started_at: at(0),
    finished_at: at(100),
  };
  const lead = {
    id: 'lead-1',
    target: 'claude',
    status: 'done',
    flow_id: 'flow-orch',
    parent_job_id: 'flow-orch',
    flow_stage: 'implement',
    flow_role: 'lead',
    started_at: at(0),
    finished_at: at(100),
  };
  // Two concurrent `api` workers: #1 errors while #2 succeeds; `tests` retries sequentially.
  const kids = [
    lead,
    {
      id: 'api-1',
      target: 'codex',
      status: 'error',
      flow_id: 'flow-orch',
      parent_job_id: 'lead-1',
      flow_stage: 'implement',
      flow_role: 'api',
      started_at: at(10),
      finished_at: at(40),
    },
    {
      id: 'api-2',
      target: 'codex',
      status: 'done',
      flow_id: 'flow-orch',
      parent_job_id: 'lead-1',
      flow_stage: 'implement',
      flow_role: 'api',
      started_at: at(12),
      finished_at: at(50),
    },
    {
      id: 'tests-1',
      target: 'grok',
      status: 'error',
      flow_id: 'flow-orch',
      parent_job_id: 'lead-1',
      flow_stage: 'implement',
      flow_role: 'tests',
      started_at: at(15),
      finished_at: at(30),
    },
    {
      id: 'tests-2',
      target: 'grok',
      status: 'done',
      flow_id: 'flow-orch',
      parent_job_id: 'lead-1',
      flow_stage: 'implement',
      flow_role: 'tests',
      started_at: at(35),
      finished_at: at(60),
    },
  ];

  const model = FV.buildFlowModel(flow, kids, null);
  const st = model.tiers[0].stages[0];
  assert.equal(st.kind, 'orchestrate');
  const workerRows = st.rows.filter((r) => r.job.worker);
  assert.equal(workerRows.length, 3);
  assert.equal(workerRows.find((r) => r.job.id === 'api-1').attempts.length, 1);
  assert.equal(workerRows.find((r) => r.job.id === 'api-2').attempts.length, 1);
  assert.equal(workerRows.find((r) => r.job.id === 'tests-2').attempts.length, 2);
  // api-1 error must not be swallowed by api-2 success.
  assert.equal(st.state, 'error');
  assert.equal(FV.stageSummary(model, st, Lzh), '3 个 worker，1 个重跑过');
  assert.equal(FV.stageSummary(model, st, Len), '3 workers, 1 retried');

  // While both concurrent api workers are running, running count is 2 (not collapsed by role).
  const runningFlow = { ...flow, status: 'running', finished_at: null };
  const runningKids = [
    { ...lead, status: 'running', finished_at: null },
    { ...kids[1], status: 'running', finished_at: null },
    { ...kids[2], status: 'running', finished_at: null },
  ];
  const liveModel = FV.buildFlowModel(runningFlow, runningKids, null);
  assert.equal(FV.flowPosition(liveModel, Lzh, '').text, '2 个 worker 同时在跑');
  assert.equal(FV.flowPosition(liveModel, Len, '').text, '2 workers running');

  // Placeholder flow computes elapsed_ms from orphan children rather than 0.
  const { top } = FV.groupBoardJobs([
    { ...kids[1], flow_id: 'flow-evicted', parent_job_id: 'flow-evicted', status: 'done' },
    { ...kids[2], flow_id: 'flow-evicted', parent_job_id: 'flow-evicted', status: 'done' },
  ]);
  assert.equal(top[0].placeholder, true);
  assert.equal(top[0].elapsed_ms, 40_000);
});

test('scanFlowPlan and readFlowGraph resolve params per job cleanly', () => {
  const devBackendFile = path.join(ROOT_DIR, '.cospan', 'flows', 'dev-backend', 'flow.mjs');
  const devBackendSrc = fs.readFileSync(devBackendFile, 'utf8');
  const defaultStages = new Map(
    scanFlowPlan(devBackendSrc)
      .flat()
      .map((s) => [s.name, s])
  );
  assert.equal(defaultStages.get('scope').agent.target, 'agy');
  assert.equal(defaultStages.get('scope').agent.model, 'gemini-4-neon');
  assert.equal(defaultStages.get('dev').agent.target, 'codex');
  assert.equal(defaultStages.get('dev').agent.model, 'gpt-6.2-sol');
  assert.equal(defaultStages.get('simplify').evaluator.model, 'gemini-4-neon');
  assert.equal(defaultStages.get('review').evaluator.model, 'gpt-6.2-sol');

  // Two jobs on the same file with different spec.params get independent predictions.
  const jobA = { id: 'flow-a', target: 'flow', model: 'dev-backend' };
  const jobB = { id: 'flow-b', target: 'flow', model: 'dev-backend' };
  const graphA = readFlowGraph({
    job: jobA,
    spec: {
      flow_name: 'dev-backend',
      flow_file: devBackendFile,
      params: { coder: 'agy/gemini-helium', reviewer: 'codex/astra', scope: 'claude/opus' },
    },
  });
  const graphB = readFlowGraph({
    job: jobB,
    spec: {
      flow_name: 'dev-backend',
      flow_file: devBackendFile,
      params: { reviewer: 'claude/sonnet' },
    },
  });
  const stagesA = new Map(graphA.plan.flat().map((s) => [s.name, s]));
  const stagesB = new Map(graphB.plan.flat().map((s) => [s.name, s]));
  assert.equal(stagesA.get('scope').agent.model, 'opus');
  assert.equal(stagesA.get('dev').agent.model, 'gemini-helium');
  assert.equal(stagesA.get('review').evaluator.model, 'astra');
  assert.equal(stagesA.get('review').fixer.model, 'gemini-helium');
  assert.equal(stagesA.get('deliver').agent.model, 'gemini-helium');
  assert.equal(stagesB.get('scope').agent.model, 'gemini-4-neon');
  assert.equal(stagesB.get('dev').agent.model, 'gpt-6.2-sol');
  assert.equal(stagesB.get('review').evaluator.model, 'sonnet');

  // Dynamic, conditional, unknown-target, or reassigned agents never invent phantom models.
  const tricky = `import { agent } from 'cospan/flow';
export const meta = { params: { requiredModel: { required: true }, 'dev.effort': 'xhigh' } };
export default async ({ prompt, params }) => {
  const missing = agent(params.requiredModel, { effort: params['dev.effort'] });
  const ternary = agent(params.flag ? 'agy/gemini-4-neon' : 'codex/gpt-6.2-sol');
  const unknownPrefix = agent(prefix + '/gpt-6.2-sol');
  const badTarget = agent('unknown-harness/foo');
  let branch = agent('codex/astra');
  branch = agent('agy/gemini-4-neon');
  await missing.run(prompt, { stage: 'missing' });
  await ternary.run(prompt, { stage: 'ternary' });
  await unknownPrefix.run(prompt, { stage: 'concat' });
  await badTarget.run(prompt, { stage: 'bad' });
  await branch.run(prompt, { stage: 'branch' });
};`;
  const trickyStages = new Map(
    scanFlowPlan(tricky)
      .flat()
      .map((s) => [s.name, s])
  );
  assert.deepEqual(trickyStages.get('missing').agent, {
    target: null,
    model: null,
    role: null,
    effort: 'xhigh',
    readonly: false,
  });
  for (const name of ['ternary', 'concat', 'bad']) {
    assert.equal(trickyStages.get(name).agent.target, null, name);
    assert.equal(trickyStages.get(name).agent.model, null, name);
  }
  assert.equal(trickyStages.get('branch').agent, null);
});
