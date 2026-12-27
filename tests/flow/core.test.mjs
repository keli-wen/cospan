import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAgyModel } from '../../src/runtime/harnesses/agy.mjs';
import * as flowExports from '../../src/runtime/flow/index.mjs';
import { listFlows, loadFlowRunner, resolveFlowFile } from '../../src/runtime/flow/loader.mjs';
import {
  renderAgyFlowSkill,
  renderCodexFlowSkill,
} from '../../src/hosts/install/flow-skill-template.mjs';
import { loadState, workspaceStateDir } from '../../src/runtime/jobs/store.mjs';
import { callTool } from '../../src/mcp/tools.mjs';
import { BIN, FAKE_FLOW_CLI, makeTempGitRepo, rmFlowDir, runFlowCospan } from '../helpers/flow.mjs';

test('agent .run(), synthesize, non-string prompt guard, .continue(), and schema repair', () => {
  assert.deepEqual(Object.keys(flowExports).sort(), [
    'agent',
    'orchestrate',
    'refine',
    'synthesize',
  ]);
  const emptyCfg = { defaults: {}, mappings: {} };
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'gemini-4.1-neon', effort: 'xhigh', config: emptyCfg }),
    'gemini-4.1-neon-xhigh'
  );
  assert.equal(
    resolveAgyModel({
      kind: 'send',
      model: 'claude-opus-6-0-medium',
      effort: 'high',
      config: emptyCfg,
    }),
    'claude-opus-6-0-high'
  );
  const repo = makeTempGitRepo();
  try {
    const flowDir = path.join(repo, '.cospan', 'flows');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'unit.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { agent, synthesize, refine } from 'cospan/flow';",
        "const neonFuture = agent('agy/gemini-4.1-neon', {",
        "  effort: 'xhigh', instructions: 'Follow AGENTS.md',",
        '});',
        "const astra60 = agent('codex/gpt-6.0-astra', { effort: 'high', readonly: true });",
        'assert.equal(neonFuture.run, neonFuture);',
        'export default async ({ prompt, task }) => {',
        '  assert.equal(task, undefined);',
        '  await assert.rejects(() => neonFuture.run({ bad: 1 }), /non-empty string/);',
        '  const [a, b] = await Promise.all([',
        '    neonFuture.run(`${prompt} A`), astra60.run(`${prompt} B`),',
        '  ]);',
        '  assert.notEqual(a.sessionId, b.sessionId); assert.equal(a.resumable, true);',
        "  assert.equal(a.target, 'agy'); assert.equal(a.model, 'gemini-4.1-neon-xhigh');",
        '  const a2 = await a.continue("Follow-up A2");',
        '  assert.equal(a2.sessionId, a.sessionId); assert.match(a2.text, /resumed=true/);',
        "  const structured = agent('codex/gpt-6.2-sol', {",
        '    schema: {',
        "      type: 'object', required: ['items', 'ok'],",
        '      properties: {',
        "        items: { type: 'array', items: { type: 'string' } }, ok: { type: 'boolean' },",
        '      },',
        '    },',
        '  });',
        '  const repaired = await structured.run("TRIGGER_SCHEMA_REPAIR");',
        '  assert.deepEqual(repaired.data, { items: ["repaired"], ok: true });',
        '  const plan = await synthesize(prompt, {',
        '    agents: [neonFuture, astra60], synthesizer: neonFuture,',
        '  });',
        '  assert.equal(plan.kind, "synthesize"); assert.equal(plan.synthesizer.kind, "agent");',
        '  assert.match(plan.proposals[0].text, /ro_flag=true ro_env=true/);',
        '  await assert.rejects(() => refine(plan, { evaluator: astra60 }), /not a synthesize/);',
        '  return `ALL_UNIT_OK modelB=${b.model} items=${repaired.data.items.join(",")}`;',
        '};',
      ].join('\n')
    );

    const listRes = runFlowCospan(['flow', 'list', '--json'], { cwd: repo });
    assert.equal(listRes.code, 0, listRes.stderr);
    assert.equal(JSON.parse(listRes.stdout).flows[0].name, 'unit');

    const fgRes = runFlowCospan(['flow', 'unit', '--foreground', '--prompt', 'Verify primitives'], {
      cwd: repo,
    });
    assert.equal(fgRes.code, 0, fgRes.stderr);
    assert.match(fgRes.stdout, /ALL_UNIT_OK modelB=gpt-6\.0-astra items=repaired/);
  } finally {
    rmFlowDir(repo);
    rmFlowDir(`${repo}-cospan-cfg`);
  }
});

test('detached flow: synthesize -> orchestrate -> refine & blocked exit 5', () => {
  const repo = makeTempGitRepo();
  const cfgDir = `${repo}-cospan-cfg`;
  try {
    const flowDir = path.join(repo, '.cospan', 'flows');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'dev.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { agent, synthesize, orchestrate, refine } from 'cospan/flow';",
        "const carbonAgent = agent('agy/gemini-4-carbon', { effort: 'high' });",
        "const neonLead = agent('agy/gemini-4-neon', { effort: 'xhigh' });",
        "const coderAgent = agent('agy/gemini-4-hydrogen', {",
        "  effort: 'high', description: 'Implement scoped API, UI, and unit test changes.',",
        '});',
        "const astraAnalyst = agent('codex/gpt-6.0-astra', { effort: 'high', readonly: true });",
        "const solReviewer = agent('codex/gpt-6.2-sol', { effort: 'high', readonly: true });",
        'export default async ({ prompt: issuePrompt }) => {',
        '  const designSynthesis = await synthesize(issuePrompt, {',
        '    agents: [carbonAgent, astraAnalyst], synthesizer: carbonAgent,',
        '  });',
        '  const leadSession = await orchestrate(designSynthesis.text, {',
        '    lead: neonLead, workers: { worker: coderAgent },',
        '  });',
        "  assert.equal(leadSession.touches(['src/*.js']), true);",
        '  return await refine(leadSession, { evaluator: solReviewer.run, maxRounds: 2 });',
        '};',
      ].join('\n')
    );

    const startRes = runFlowCospan(
      ['flow', 'dev', '--json', '--prompt', 'Ship user profile API, UI, and tests'],
      { cwd: repo }
    );
    assert.equal(startRes.code, 0, startRes.stderr);
    const { flow_id: flowId } = JSON.parse(startRes.stdout);

    const waitRes = runFlowCospan(['wait', flowId, '--timeout', '90s'], { cwd: repo });
    assert.equal(waitRes.code, 0, waitRes.stderr);
    assert.match(waitRes.stdout, /\[Refine: PASS in 1 fix round\(s\) — Null guard verified/);
    assert.match(waitRes.stdout, /Lead fixed null guard/);

    process.env.COSPAN_HOME = cfgDir;
    const state = loadState(repo);
    const jobsDir = path.join(workspaceStateDir(repo), 'jobs');
    const leakedRosters = fs.readdirSync(jobsDir).filter((f) => f.endsWith('.roster.json'));
    delete process.env.COSPAN_HOME;
    assert.deepEqual(leakedRosters, [], 'orchestrate roster files should be cleaned up on finish');

    const childJobs = state.jobs.filter((j) => j.flow_id === flowId && j.id !== flowId);
    const dynamicWorkers = childJobs.filter((j) => j.flow_role === 'worker');
    const leadJob = childJobs.find((j) => j.flow_role === 'lead' && !j.continued_from);
    assert.equal(dynamicWorkers.length, 3);
    assert.ok(leadJob);
    for (const w of dynamicWorkers) assert.equal(w.parent_job_id, leadJob.id);

    const traceRes = runFlowCospan(['flow', 'trace', flowId, '--json'], { cwd: repo });
    assert.equal(traceRes.code, 0, traceRes.stderr);
    const traceJson = JSON.parse(traceRes.stdout);
    const tracedWorkers = traceJson.steps.filter((s) => s.role === 'worker');
    assert.equal(tracedWorkers.length, 3, 'orchestrate spawned workers must appear in flow trace');

    fs.writeFileSync(
      path.join(flowDir, 'blocked.mjs'),
      [
        "import { agent, refine } from 'cospan/flow';",
        "const coderAgent = agent('agy/gemini-4-hydrogen');",
        'export default async ({ prompt }) => {',
        '  const coderSession = await coderAgent.run(prompt);',
        '  const stopGate = () => ({ verdict: "blocked", summary: "Missing prod secret" });',
        '  return refine(coderSession, { evaluator: stopGate });',
        '};',
      ].join('\n')
    );
    const bStart = runFlowCospan(['flow', 'blocked', '--json', '--prompt', 'deploy'], {
      cwd: repo,
    });
    const blockedId = JSON.parse(bStart.stdout).flow_id;
    const bWait = runFlowCospan(['wait', blockedId, '--timeout', '45s'], {
      cwd: repo,
    });
    assert.equal(bWait.code, 5, bWait.stdout);
    assert.match(bWait.stdout, /status=attention/);
    assert.match(bWait.stdout, /\[Refine: BLOCKED in 0 fix round\(s\) — Missing prod secret\]/);
  } finally {
    delete process.env.COSPAN_HOME;
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('caught synthesize() failure cancels slow sibling without killing unrelated job', () => {
  const repo = makeTempGitRepo();
  const cfgDir = `${repo}-cospan-cfg`;
  try {
    const adhoc = path.join(repo, 'synth-abort.mjs');
    fs.writeFileSync(
      adhoc,
      [
        "import { agent, synthesize } from 'cospan/flow';",
        "const fastFail = agent('agy/gemini-4-neon', {",
        "  readonly: true, instructions: 'TRIGGER_STEP_FAIL',",
        '});',
        "const slowHang = agent('agy/gemini-4-carbon', {",
        "  readonly: true, instructions: 'TRIGGER_HANG_STEP',",
        '});',
        "const bystander = agent('codex/gpt-6.2-sol', { readonly: true });",
        'export default async ({ prompt }) => {',
        '  const sidePromise = bystander.run(prompt);',
        '  let caught = false;',
        '  try {',
        '    await synthesize(prompt, { agents: [fastFail, slowHang], synthesizer: bystander });',
        '  } catch { caught = true; }',
        '  const sideSession = await sidePromise;',
        '  return `RECOVERED=${caught} SIDE=${sideSession.target}`;',
        '};',
      ].join('\n')
    );

    const res = runFlowCospan(['flow', adhoc, '--foreground', '--prompt', 'check isolation'], {
      cwd: repo,
    });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /RECOVERED=true SIDE=codex/);

    process.env.COSPAN_HOME = cfgDir;
    const jobs = loadState(repo).jobs || [];
    delete process.env.COSPAN_HOME;
    const hungJob = jobs.find((j) => j.model && j.model.includes('carbon'));
    assert.equal(hungJob?.status, 'canceled');
  } finally {
    delete process.env.COSPAN_HOME;
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('cospan cancel <flow-id> cascades cancellation to running child harness jobs', async () => {
  const repo = makeTempGitRepo();
  const cfgDir = `${repo}-cospan-cfg`;
  try {
    const adhocFlow = path.join(repo, 'hang-flow.mjs');
    fs.writeFileSync(
      adhocFlow,
      [
        "import { agent } from 'cospan/flow';",
        "const slowAgent = agent('agy/gemini-4-neon');",
        'export default async ({ prompt }) => slowAgent.run(prompt);',
      ].join('\n')
    );

    const startRes = runFlowCospan(['flow', adhocFlow, '--json', '--prompt', 'TRIGGER_HANG_STEP'], {
      cwd: repo,
    });
    const { flow_id: flowId } = JSON.parse(startRes.stdout);

    let childJob = null;
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline && !childJob) {
      process.env.COSPAN_HOME = cfgDir;
      const jobs = loadState(repo).jobs || [];
      delete process.env.COSPAN_HOME;
      childJob = jobs.find((j) => j.flow_id === flowId && j.target === 'agy');
      if (!childJob) await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(childJob);

    const cancelRes = runFlowCospan(['cancel', flowId], { cwd: repo });
    assert.equal(cancelRes.code, 0, cancelRes.stderr);
    runFlowCospan(['wait', flowId, '--timeout', '15s'], { cwd: repo });

    const childStatus = runFlowCospan(['status', childJob.id], { cwd: repo });
    assert.equal(childStatus.code, 4, childStatus.stdout);
    assert.equal(JSON.parse(childStatus.stdout).status, 'canceled');
  } finally {
    delete process.env.COSPAN_HOME;
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('cospan_flow MCP tool lists flows and passes prompt cleanly to flow runner', async () => {
  const repo = makeTempGitRepo();
  const cfgDir = `${repo}-cospan-cfg`;
  const env = {
    AGY_BIN: FAKE_FLOW_CLI,
    CODEX_BIN: FAKE_FLOW_CLI,
    COSPAN_HOME: cfgDir,
    COSPAN_CONFIG_DIR: cfgDir,
  };
  try {
    const flowDir = path.join(repo, '.cospan', 'flows');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'quick.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { agent } from 'cospan/flow';",
        "const fastAgent = agent('agy/gemini-4-hydrogen', { readonly: true });",
        'export default async ({ prompt }) => {',
        "  assert.equal(prompt, 'Hello from MCP flow');",
        '  return fastAgent.run(prompt);',
        '};',
      ].join('\n')
    );

    const listRes = await callTool(BIN, 'cospan_flow', { cwd: repo, list: true }, { env });
    assert.equal(JSON.parse(listRes.content[0].text).flows[0].name, 'quick');

    const startArgs = { cwd: repo, flow: 'quick', prompt: 'Hello from MCP flow' };
    const startRes = await callTool(BIN, 'cospan_flow', startArgs, { env });
    const { flow_id: flowId } = JSON.parse(startRes.content[0].text);

    const waitArgs = { cwd: repo, id: flowId, timeout: '45s' };
    const waitRes = await callTool(BIN, 'cospan_wait', waitArgs, { env });
    assert.equal(waitRes.isError, false);
    assert.match(waitRes.content[0].text, /exit_code=0 status=done/);
    assert.match(waitRes.content[0].text, /ro_flag=true/);
  } finally {
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('skill-template renders 4 primitives, Core Flow Principles, and Session example', () => {
  const agySkill = renderAgyFlowSkill();
  const codexSkill = renderCodexFlowSkill();
  const expectedImport = /import \{ agent, synthesize, orchestrate, refine \} from 'cospan\/flow'/;
  for (const text of [agySkill, codexSkill]) {
    assert.match(text, expectedImport);
    assert.doesNotMatch(text, /minQuorum/);
    assert.match(text, /Core Flow Principles/);
    assert.match(text, /Closed session pipelines/);
    assert.match(text, /leadSession/);
    assert.match(text, /worker roster/);
    assert.match(text, /Self-evident, unabbreviated names in `\.mjs`/);
    assert.match(text, /if \(coderSession\.blocked\) return coderSession;/);
    assert.match(text, /coderSession = await refine\(coderSession, \{\s*evaluator: codeReviewer/);
    assert.match(text, /coderSession = await refine\(coderSession, \{\s*evaluator: diffSimplifier/);
    assert.match(text, /Default to `<workspace>\/\.cospan\/flows\/<name>\/` when authoring flows/);
    assert.match(text, /export const meta/);
    assert.match(text, /flow info <name>/);
    assert.match(text, /--param k=v/);
    assert.match(text, /when to reuse vs\. start fresh/i);
    assert.match(text, /Start a fresh session/i);
    assert.match(text, /\{ round, stage, criteria, task, manifest \}/);
    assert.match(text, /Let `criteria` own acceptance/i);
    assert.match(text, /Unresolved Review Blockers/);
    assert.match(text, /coderSession\.continue\(openPrPrompt/);
  }
  assert.match(agySkill, /name: cospan-flow/);
  assert.match(codexSkill, /name: flow/);

  const repoRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const bundledFlowSkill = fs.readFileSync(
    path.join(repoRootDir, 'skills', 'flow', 'SKILL.md'),
    'utf8'
  );
  assert.equal(
    bundledFlowSkill,
    renderCodexFlowSkill({ cospanBin: '<skill-dir>/../../bin/cospan.mjs' })
  );
});

test('in-repo .cospan/flows ships loadable dev-backend, dev-misc, and review presets', async () => {
  const repoRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const wsFlows = listFlows(repoRootDir).filter((item) => item.scope === 'workspace');
  assert.deepEqual(
    wsFlows.map((item) => item.name),
    ['dev-backend', 'dev-misc', 'review']
  );

  for (const name of ['dev-backend', 'dev-misc', 'review']) {
    const resolved = resolveFlowFile(name, repoRootDir);
    assert.equal(resolved.scope, 'workspace');
    const runner = await loadFlowRunner(resolved.filePath);
    assert.equal(typeof runner, 'function');
  }

  for (const [name, envPrefix] of [
    ['dev-backend', 'COSPAN_DEV_BACKEND'],
    ['dev-misc', 'COSPAN_DEV_MISC'],
  ]) {
    const src = fs.readFileSync(
      path.join(repoRootDir, '.cospan', 'flows', name, 'flow.mjs'),
      'utf8'
    );
    assert.match(src, new RegExp(`${envPrefix}_CODER`));
    assert.match(src, new RegExp(`${envPrefix}_EFFORT`));
    assert.match(src, /Unresolved Review Blockers/);
    assert.match(src, /blocked:\s*true/);
    assert.match(src, /evaluator: codeReviewer/);
    assert.match(src, /evaluator: diffSimplifier/);
    assert.match(src, /maxRounds: 2/);
    assert.match(src, /maxRounds: 1/);
    assert.doesNotMatch(src, /VERDICT_SCHEMA/);
  }
});
