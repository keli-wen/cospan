import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createFlowTrace,
  renderTraceFooter,
  renderTraceMarkdown,
  summarizeTrace,
  traceFilePath,
} from '../../src/runtime/flow/trace.mjs';
import { shortModelLabel } from '../../src/runtime/flow/trace-render.mjs';
import { loadState } from '../../src/runtime/jobs/store.mjs';
import { makeTempGitRepo, rmFlowDir, runFlowCospan } from '../helpers/flow.mjs';

function hasIncrementalStepOnDisk(savedTrace) {
  if (!fs.existsSync(savedTrace)) return false;
  try {
    const disk = JSON.parse(fs.readFileSync(savedTrace, 'utf8'));
    return Array.isArray(disk.steps) && disk.steps.length >= 1;
  } catch {
    return false;
  }
}

async function waitForIncrementalTraceStep(liveId, repo, cfgDir, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  process.env.COSPAN_HOME = cfgDir;
  const savedTrace = traceFilePath(liveId, repo);
  delete process.env.COSPAN_HOME;
  while (Date.now() < deadline) {
    if (hasIncrementalStepOnDisk(savedTrace)) {
      const probe = runFlowCospan(['flow', 'trace', liveId, '--json'], { cwd: repo });
      if (probe.code === 0) return JSON.parse(probe.stdout);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

test('summarizeTrace, renderTraceMarkdown, shortModelLabel, and renderTraceFooter', () => {
  assert.equal(shortModelLabel('gemini-4-neon-high', 'agy'), 'gemini-4-neon');
  assert.equal(shortModelLabel('qwen-max', 'dsh'), 'qwen-max');
  assert.equal(shortModelLabel('gpt-custom-high', 'codex', 'high'), 'gpt-custom-high');
  const trace = createFlowTrace({
    flowId: 'flow-261125000000-abc123',
    flowName: 'planar-dev',
    startedAt: '2026-11-25T00:00:00.000Z',
  });
  trace.record({
    stage: 'dev',
    role: 'coder',
    target: 'agy',
    model: 'gemini-4-neon-high',
    startedAt: '2026-11-25T00:00:00.000Z',
    finishedAt: '2026-11-25T00:10:00.000Z',
  });
  trace.record({
    stage: 'review:eval0',
    role: 'evaluator',
    target: 'codex',
    model: 'gpt-6.2-sol',
    startedAt: '2026-11-25T00:10:00.000Z',
    finishedAt: '2026-11-25T00:13:00.000Z',
    verdict: 'revise',
    summary: 'Missing guard | edge case',
  });
  trace.record({
    stage: 'review:fix1',
    role: 'coder',
    target: 'agy',
    model: 'gemini-4-neon-high',
    startedAt: '2026-11-25T00:13:00.000Z',
    finishedAt: '2026-11-25T00:22:00.000Z',
  });
  trace.record({
    stage: 'review:eval1',
    role: 'evaluator',
    target: 'codex',
    model: 'gpt-6.2-sol',
    startedAt: '2026-11-25T00:22:00.000Z',
    finishedAt: '2026-11-25T00:24:00.000Z',
    verdict: 'pass',
    summary: 'Guard verified',
  });
  trace.finish('2026-11-25T00:24:00.000Z');

  const data = trace.toJSON();
  const sum = summarizeTrace(data);
  assert.equal(sum.groups.length, 2);
  assert.equal(sum.groups[1].name, 'review');
  assert.equal(sum.groups[1].fixRounds, 1);
  assert.deepEqual(sum.groups[1].models, ['gpt-6.2-sol', 'gemini-4-neon']);
  assert.match(sum.conclusion, /\*\*review\*\* was the top bottleneck at \*\*14m 00s \(58%\)\*\*/);
  assert.match(sum.conclusion, /1 fix round: 9m 00s fixing, 5m 00s evaluating/);
  assert.match(sum.conclusion, /followed by \*\*dev\*\* at \*\*10m 00s \(42%\)\*\*/);

  const md = renderTraceMarkdown(data);
  assert.match(md, /^<!-- cospan-flow-trace:start -->\n/);
  assert.match(md, /\n<!-- cospan-flow-trace:end -->$/);
  assert.match(md, /### Agent Workflow Trace \(`cospan-flow: planar-dev` · `24m 00s`\)/);
  assert.match(md, /```mermaid\nflowchart LR/);
  assert.match(md, /s0\["dev<br\/>gemini-4-neon · 10m 00s \(42%\)"\]/);
  assert.match(md, /s1\["review · PASS<br\/>gpt-6\.2-sol ↔ gemini-4-neon · 14m 00s \(58%\)"\]/);
  assert.match(md, /s1 -\. "1 fix" \.-> s1/);
  assert.match(md, /Missing guard \\\| edge case/);

  const appended = trace.upsertIn('## Summary\nCloses #1');
  assert.match(appended, /^## Summary\nCloses #1\n\n<!-- cospan-flow-trace:start -->/);
  trace.record({
    stage: 'pr',
    role: 'coder',
    target: 'agy',
    model: 'gemini-4-neon-high',
    startedAt: '2026-11-25T00:24:00.000Z',
    finishedAt: '2026-11-25T00:26:00.000Z',
  });
  trace.finish('2026-11-25T00:26:00.000Z');
  const replaced = trace.upsertIn(appended);
  assert.equal((replaced.match(/cospan-flow-trace:start/gu) || []).length, 1);
  assert.match(replaced, /`26m 00s`/);
  assert.match(replaced, /s2\["pr<br\/>gemini-4-neon · 2m 00s/);

  const footer = renderTraceFooter(data);
  assert.match(footer, /\[cospan flow profile: planar-dev \| total 24m 00s/);
  assert.match(footer, /cospan flow trace flow-261125000000-abc123 --markdown/);
});

test('flow persists compact .trace.json incrementally and handles missing files', async () => {
  const repo = makeTempGitRepo('cospan-trace-test-', '# trace test\n');
  const cfgDir = `${repo}-cospan-cfg`;
  try {
    const flowDir = path.join(repo, '.cospan', 'flows', 'demo');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'flow.mjs'),
      [
        "import { agent, refine } from 'cospan/flow';",
        "const coder = agent('agy/gemini-4-neon', { effort: 'high' });",
        "const reviewer = agent('codex/gpt-6.2-sol', { effort: 'high', readonly: true });",
        'export default async ({ prompt, trace }) => {',
        "  let coderSession = await coder.run(prompt, { stage: 'dev' });",
        '  coderSession = await refine(coderSession, {',
        "    evaluator: reviewer, criteria: 'PROSE_CRITERIA', maxRounds: 2, stage: 'review',",
        '  });',
        '  let jsCount = 0;',
        '  coderSession = await refine(coderSession, {',
        "    stage: 'gate',",
        '    evaluator: () => ({ pass: ++jsCount >= 1, summary: "Gate passed" }),',
        '  });',
        '  return `INLINE_TRACE:\\n${trace.toMarkdown()}`;',
        '};',
      ].join('\n')
    );

    const startRes = runFlowCospan(['flow', 'demo', '--json', '--prompt', 'PROSE_TASK'], {
      cwd: repo,
    });
    assert.equal(startRes.code, 0, startRes.stderr);
    const { flow_id: flowId } = JSON.parse(startRes.stdout);

    const waitRes = runFlowCospan(['wait', flowId, '--timeout', '60s'], { cwd: repo });
    assert.equal(waitRes.code, 0, waitRes.stderr);
    assert.match(waitRes.stdout, /INLINE_TRACE:/);
    assert.match(waitRes.stdout, /### Agent Workflow Trace \(`cospan-flow: demo`/);
    assert.match(waitRes.stdout, /\[cospan flow profile: demo \| total /);
    assert.match(waitRes.stdout, /`gate`/);

    const mdRes = runFlowCospan(['flow', 'trace', flowId, '--markdown'], { cwd: repo });
    assert.equal(mdRes.code, 0, mdRes.stderr);
    assert.match(mdRes.stdout, /flowchart LR/);
    assert.match(mdRes.stdout, /review · PASS/);
    assert.match(mdRes.stdout, /s1 -\. "1 fix" \.-> s1/);

    const latestRes = runFlowCospan(['flow', 'trace', '--json'], { cwd: repo });
    assert.equal(latestRes.code, 0, latestRes.stderr);
    const parsed = JSON.parse(latestRes.stdout);
    assert.equal(parsed.flowId, flowId);
    assert.equal(parsed.steps.length, 5);
    assert.equal(parsed.summary.stepCount, 5);

    // Compact disk format: raw .trace.json omits derived `summary`
    process.env.COSPAN_HOME = cfgDir;
    const savedTrace = traceFilePath(flowId, repo);
    assert.equal(fs.existsSync(savedTrace), true);
    const rawOnDisk = JSON.parse(fs.readFileSync(savedTrace, 'utf8'));
    assert.equal('summary' in rawOnDisk, false, 'raw .trace.json should not duplicate summary');
    assert.equal(rawOnDisk.steps.length, 5);
    fs.unlinkSync(savedTrace);
    const childJob = loadState(repo).jobs.find((j) => j.flow_id === flowId && j.id !== flowId);
    delete process.env.COSPAN_HOME;

    // Missing .trace.json on finished flow fails cleanly with explicit message
    const missingRes = runFlowCospan(['flow', 'trace', flowId], { cwd: repo });
    assert.notEqual(missingRes.code, 0);
    assert.match(missingRes.stderr, /trace file not found/);

    const badRes = runFlowCospan(['flow', 'trace', childJob.id], { cwd: repo });
    assert.notEqual(badRes.code, 0);
    assert.match(badRes.stderr, /not a flow/);

    // Incremental persistence: mid-flight trace exposes completed step before flow finishes
    const liveFile = path.join(repo, 'live-trace.mjs');
    fs.writeFileSync(
      liveFile,
      [
        "import { agent } from 'cospan/flow';",
        "const a = agent('agy/gemini-4-neon', { readonly: true });",
        'export default async () => {',
        "  await a.run('PROSE_TASK', { stage: 'step1' });",
        "  return await a.run('TRIGGER_HANG_STEP', { stage: 'step2' });",
        '};',
      ].join('\n')
    );
    const liveStart = runFlowCospan(['flow', liveFile, '--json', '--prompt', 'live'], {
      cwd: repo,
    });
    assert.equal(liveStart.code, 0, liveStart.stderr);
    const { flow_id: liveId } = JSON.parse(liveStart.stdout);
    try {
      const liveTrace = await waitForIncrementalTraceStep(liveId, repo, cfgDir);
      assert.ok(liveTrace, 'expected incremental .trace.json flush while flow is still running');
      assert.equal(liveTrace.steps[0].stage, 'step1');
      assert.equal(liveTrace.finishedAt, null);
    } finally {
      assert.equal(runFlowCospan(['cancel', liveId], { cwd: repo }).code, 0);
      runFlowCospan(['wait', liveId, '--timeout', '15s'], { cwd: repo });
    }
  } finally {
    delete process.env.COSPAN_HOME;
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('a retry only clears the superseded failure when adjacent steps share a stage', () => {
  const summary = summarizeTrace({
    steps: [
      { stage: 'review:eval0', checkpointIndex: 0, groupId: 'review#1', verdict: 'revise' },
      { stage: 'review:eval0', checkpointIndex: 1, groupId: 'review#2', verdict: 'blocked' },
      { stage: 'override', checkpointIndex: 1, resumeStage: 'review' },
      { stage: 'review:eval1', checkpointIndex: 1, groupId: 'review#3', verdict: 'pass' },
      { stage: 'agent', checkpointIndex: 2 },
      { stage: 'agent', checkpointIndex: 3, status: 'error' },
      { stage: 'resume', checkpointIndex: 3, resumeStage: 'agent' },
      { stage: 'agent', checkpointIndex: 3 },
    ],
  });
  assert.match(summary.conclusion, /Flagged: review \(REVISE\)\.$/);
  assert.ok(
    summary.groups.some((group) => group.failed),
    'keep prior attempt in profile'
  );
});
