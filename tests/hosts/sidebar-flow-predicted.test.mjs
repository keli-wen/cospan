import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { scanFlowPlan } from '../../src/runtime/flow/board-graph.mjs';
import { ROOT_DIR } from '../helpers/paths.mjs';
import { flowJobs, jobListing, settle, withBoardDom } from '../helpers/board-dom.mjs';

async function assertPredictedGhosts({
  flowId,
  source,
  jobs,
  originStage,
  contStage,
  summaryRe,
  label,
  wrongIconSel,
}) {
  await withBoardDom(async ({ CospanBoard, container }) => {
    const board = CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: () => ({ workspaceLabel: '/ws', sessionId: 's1' }),
      ...jobListing(() => jobs),
      fetchDetail: async (id) =>
        id === flowId
          ? {
              ok: true,
              flow_graph: {
                name: flowId,
                plan: scanFlowPlan(source),
                steps: [{ stage: 'review:eval0', job_id: 'eval-0', verdict: 'revise' }],
              },
            }
          : { ok: true },
    });
    try {
      await settle();
      board.openFlow(flowId);
      await settle();
      const stages = new Map(
        [...container.querySelectorAll('.fp-stage')].map((el) => [
          el.querySelector('.fp-sname').textContent,
          el,
        ])
      );
      const originIcon = stages.get(originStage).querySelector('.fp-row .px-slot').innerHTML;
      assert.match(originIcon, /<svg/);
      if (wrongIconSel) {
        const [wrongStage, sel] = wrongIconSel;
        const wrongIcon = stages.get(wrongStage).querySelector(sel).innerHTML;
        assert.notEqual(originIcon, wrongIcon);
      }
      for (const stageName of ['review', contStage]) {
        const ghost = stages.get(stageName).querySelector('.fp-row.is-ghost');
        assert.equal(ghost.querySelector('.fp-model').textContent, label);
        assert.equal(ghost.querySelector('.px-slot').innerHTML, originIcon);
      }
      assert.match(stages.get(contStage).querySelector('.fp-ssum').textContent, summaryRe);
    } finally {
      board.destroy();
    }
  });
}

test('flow page inherits live session target, model, and effort in predicted rows', async () => {
  const envFlow = `import { agent, refine } from 'cospan/flow';
const coder = agent(process.env.COSPAN_DEV_BACKEND_CODER || 'codex/gpt-6.2-sol', {
  effort: process.env.COSPAN_DEV_BACKEND_EFFORT || 'high',
  role: 'coder',
});
const reviewer = agent('codex/gpt-6.2-sol', { effort: 'high', readonly: true, role: 'reviewer' });
export default async ({ prompt }) => {
  let s = await coder.run(prompt, { stage: 'dev' });
  s = await refine(s, { evaluator: reviewer, maxRounds: 2, stage: 'review' });
  return s.continue('deliver', { stage: 'deliver' });
};`;
  const orchFlow = `import { agent, orchestrate, refine } from 'cospan/flow';
const lead = agent('agy/gemini-4-neon', { effort: 'high', role: 'lead' });
const auditor = agent('codex/gpt-6.2-sol', { effort: 'high', readonly: true, role: 'reviewer' });
const worker = agent('claude/opus', { effort: 'low' });
export default async ({ prompt }) => {
  let s = await orchestrate(prompt, { lead, workers: { worker }, stage: 'implement' });
  s = await refine(s, { evaluator: auditor, maxRounds: 2, stage: 'review' });
  return s.continue('verify gates', { stage: 'verify' });
};`;
  const kid = (flowId, id, fields) => ({
    id,
    status: 'done',
    flow_id: flowId,
    parent_job_id: flowId,
    ...fields,
  });
  const evalJob = (flowId, s) =>
    kid(flowId, 'eval-0', {
      target: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      flow_stage: 'review:eval0',
      flow_role: 'reviewer',
      started_at: `2026-01-01T00:00:0${s}Z`,
      finished_at: `2026-01-01T00:00:0${s + 2}Z`,
    });
  for (const live of [
    { target: 'codex', model: 'gpt-6.3-astra', effort: 'high', label: '6.3-astra · high' },
    {
      target: 'claude',
      model: 'claude-opus',
      effort: 'medium',
      label: 'opus · medium',
      wrongIconSel: ['review', '.fp-row:not(.is-ghost) .px-slot'],
    },
  ]) {
    const flowId = 'flow-env-1';
    const root = { id: flowId, target: 'flow', status: 'running', caller_match: true };
    const dev = kid(flowId, 'dev-1', {
      target: live.target,
      model: live.model,
      effort: live.effort,
      flow_stage: 'dev',
      flow_role: 'coder',
      started_at: '2026-01-01T00:00:01Z',
      finished_at: '2026-01-01T00:00:05Z',
    });
    await assertPredictedGhosts({
      flowId,
      source: envFlow,
      jobs: [root, dev, evalJob(flowId, 6)],
      originStage: 'dev',
      contStage: 'deliver',
      summaryRe: /dev (编码|coder)/,
      label: live.label,
      wrongIconSel: live.wrongIconSel,
    });
  }
  const orchId = 'flow-orch-1';
  await assertPredictedGhosts({
    flowId: orchId,
    source: orchFlow,
    jobs: [
      { id: orchId, target: 'flow', status: 'running', caller_match: true },
      kid(orchId, 'lead-1', {
        target: 'agy',
        model: 'gemini-helium',
        effort: 'xhigh',
        flow_stage: 'implement',
        flow_role: 'lead',
        started_at: '2026-01-01T00:00:01Z',
        finished_at: '2026-01-01T00:00:05Z',
      }),
      kid(orchId, 'worker-1', {
        target: 'claude',
        model: 'claude-opus',
        effort: 'low',
        parent_job_id: 'lead-1',
        flow_stage: 'implement',
        flow_role: 'worker',
        started_at: '2026-01-01T00:00:02Z',
        finished_at: '2026-01-01T00:00:04Z',
      }),
      evalJob(orchId, 6),
    ],
    originStage: 'implement',
    contStage: 'verify',
    summaryRe: /implement (主控|lead)/,
    label: 'helium · xhigh',
    wrongIconSel: ['implement', '.fp-par .fp-row .px-slot'],
  });
});

for (const target of ['kiro', 'pi']) {
  test(`${target} jobs use the same pixel icon in cards and Flow steps`, async () => {
    await withBoardDom(async ({ CospanBoard, container, window }) => {
      const jobs = flowJobs()
        .filter((job) => job.caller_match || job.flow_id === 'flow-run-1')
        .map((job) => (job.target === 'flow' ? job : { ...job, target, model: null }));
      const board = CospanBoard.mount(container, {
        getInitialState: () => ({ workspaceLabel: '/flow', sessionId: 's' }),
        ...jobListing(() => jobs, '/flow'),
        fetchDetail: async () => ({ ok: true }),
      });
      await settle();
      const svg = fs.readFileSync(path.join(ROOT_DIR, `assets/icons/${target}-pixel.svg`), 'utf8');
      const asset = new window.DOMParser().parseFromString(svg, 'image/svg+xml');
      const paths = (node) =>
        [...node.querySelectorAll('path')].map((p) => [
          p.getAttribute('fill'),
          p.getAttribute('d'),
        ]);
      const expected = paths(asset);
      assert.ok(expected.length);
      assert.deepEqual(
        paths(container.querySelector('[data-kind="job"] .cospan-task-icon')),
        expected
      );
      board.openFlow('flow-run-1');
      await settle();
      assert.deepEqual(paths(container.querySelector('.fp-job .px-slot')), expected);
      board.destroy();
    });
  });
}

test('shortModelLabel unifies embedded agy effort suffixes with separate efforts', () => {
  const sandbox = { CospanUI: {} };
  const src = fs.readFileSync(path.join(ROOT_DIR, 'web', 'cospan-format.js'), 'utf8');
  vm.runInNewContext(src, sandbox);
  const { shortModelLabel } = sandbox.CospanUI.format;
  assert.equal(shortModelLabel('gemini-4-neon-high', 'high'), '4-neon · high');
  assert.equal(shortModelLabel('gemini-4-neon-high', null), '4-neon · high');
  assert.equal(shortModelLabel('gemini-4-neon', 'high'), '4-neon · high');
  assert.equal(shortModelLabel('gemini-helium-xhigh', 'xhigh'), 'helium · xhigh');
  assert.equal(shortModelLabel('gemini-helium-medium', null), 'helium · medium');
  assert.equal(shortModelLabel('claude-opus-5-5-medium', null), 'opus-5-5 · medium');
  assert.equal(shortModelLabel('gpt-6.3-astra', 'high'), '6.3-astra · high');
  assert.equal(shortModelLabel('qwen-max', null), 'qwen-max');
  assert.equal(shortModelLabel('', 'high'), 'default · high');
});

test('predicted parameterized stages show overrides and never misidentify unknowns', async () => {
  const source = `import { agent, refine } from 'cospan/flow';
export const meta = {
  params: {
    reviewer: 'codex/gpt-6.2-sol',
    dynamic: { required: true },
  },
};
export default async ({ prompt, params }) => {
  const dyn = agent(params.dynamic);
  const rev = agent(params.reviewer, { effort: 'high', readonly: true, role: 'reviewer' });
  const s = await dyn.run(prompt, { stage: 'draft' });
  return refine(s, { evaluator: rev, maxRounds: 1, stage: 'review' });
};`;
  await withBoardDom(async ({ CospanBoard, container }) => {
    const flowId = 'flow-param-1';
    const board = CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: () => ({ workspaceLabel: '/ws', sessionId: 's1' }),
      ...jobListing(() => [{ id: flowId, target: 'flow', status: 'running', caller_match: true }]),
      fetchDetail: async () => ({
        ok: true,
        flow_graph: {
          name: 'param-flow',
          plan: scanFlowPlan(source, { reviewer: 'claude/opus' }),
          steps: [],
        },
      }),
    });
    try {
      await settle();
      board.openFlow(flowId);
      await settle();
      const stages = new Map(
        [...container.querySelectorAll('.fp-stage')].map((el) => [
          el.querySelector('.fp-sname').textContent,
          el,
        ])
      );
      const draftGhost = stages.get('draft').querySelector('.fp-row.is-ghost');
      assert.equal(draftGhost.querySelector('.px-slot').innerHTML, '');
      assert.equal(draftGhost.querySelector('.fp-model').textContent, '');
      const reviewGhost = stages.get('review').querySelector('.fp-row.is-ghost');
      assert.match(reviewGhost.querySelector('.px-slot').innerHTML, /<svg/);
      assert.equal(reviewGhost.querySelector('.fp-model').textContent, 'opus · high');
    } finally {
      board.destroy();
    }
  });
});
