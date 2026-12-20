import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { scanFlowPlan } from '../../src/runtime/flow/board-graph.mjs';
import { ROOT_DIR } from '../helpers/paths.mjs';
import { jobListing, settle, withBoardDom } from '../helpers/board-dom.mjs';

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
        model: 'gemini-4-helium',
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
    label: '4-helium · xhigh',
    wrongIconSel: ['implement', '.fp-par .fp-row .px-slot'],
  });
});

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
