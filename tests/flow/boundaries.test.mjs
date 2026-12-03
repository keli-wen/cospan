import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractStructuredJson, validateJsonSchema } from '../../src/flow/schema.mjs';
import { loadState, updateState, workspaceStateDir } from '../../src/job-store.mjs';
import { callTool } from '../../src/mcp/tools.mjs';
import { BIN, makeTempGitRepo, runFlowCospan } from '../helpers/flow.mjs';

test('access preservation: .continue() readonly, --readonly, --restricted, --config', () => {
  const repo = makeTempGitRepo('cospan-access-');
  const cfgDir = `${repo}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  try {
    const flowDir = path.join(repo, '.cospan', 'flows');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'access.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { agent, orchestrate } from 'cospan/flow';",
        "const writablePreset = agent('agy/custom-alias', { effort: 'high' });",
        "const lead = agent('agy/gemini-4-neon');",
        "const worker = agent('agy/custom-alias', { readonly: true });",
        'export default async ({ prompt }) => {',
        '  const t1 = await writablePreset.run(prompt, { readonly: true });',
        '  assert.equal(t1.readonly, true);',
        '  assert.match(t1.text, /ro_flag=true/);',
        '  const t2 = await t1.continue("follow up");',
        '  assert.equal(t2.readonly, true);',
        '  assert.match(t2.text, /ro_flag=true/);',
        '  await orchestrate("orch", { lead, workers: { worker } });',
        '  return `ACCESS_OK model=${t1.model}`;',
        '};',
      ].join('\n')
    );

    const roReject = runFlowCospan(['flow', 'access', '--readonly', '--prompt', 'go'], {
      cwd: repo,
    });
    assert.notEqual(roReject.code, 0);
    assert.match(roReject.stderr, /agent\(\.\.\., \{ readonly: true \}\)/);

    const customCfg = path.join(repo, 'custom-cospan.json');
    fs.writeFileSync(
      customCfg,
      JSON.stringify({ mappings: { agy: { 'custom-alias': 'gemini-9-test' } } }) + '\n'
    );
    const res = runFlowCospan(
      [
        'flow',
        'access',
        '--foreground',
        '--restricted',
        '--config',
        customCfg,
        '--prompt',
        'check access',
      ],
      { cwd: repo }
    );
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /ACCESS_OK model=gemini-9-test-high/);

    process.env.COSPAN_HOME = cfgDir;
    const jobs = loadState(repo).jobs || [];
    const childJobs = jobs.filter((j) => j.target !== 'flow');
    assert.ok(childJobs.length >= 4);
    for (const j of childJobs) {
      assert.equal(j.permissions, 'restricted', `job ${j.id} must inherit restricted`);
    }
    const rosterWorker = childJobs.find((j) => j.flow_role === 'worker');
    assert.ok(rosterWorker);
    assert.equal(rosterWorker.model, 'gemini-9-test-medium');
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test('MCP cwd boundary validation and flow spawn repo/owner rejection', async () => {
  const repoA = makeTempGitRepo('cospan-bound-a-');
  const repoB = makeTempGitRepo('cospan-bound-b-');
  const cfgDir = `${repoA}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  try {
    const missingDir = path.join(os.tmpdir(), `cospan-missing-${Date.now()}`);
    const badMissing = await callTool(BIN, 'cospan_status', { cwd: missingDir });
    assert.equal(badMissing.isError, true);
    assert.match(badMissing.content[0].text, /does not exist/);

    const filePath = path.join(repoA, 'README.md');
    const badFile = await callTool(BIN, 'cospan_status', { cwd: filePath });
    assert.equal(badFile.isError, true);
    assert.match(badFile.content[0].text, /not a directory/);

    const noCwd = await callTool(BIN, 'cospan_status', {});
    assert.equal(noCwd.isError, true);
    assert.match(noCwd.content[0].text, /Missing required `cwd`/);

    process.env.COSPAN_HOME = cfgDir;
    const jobsDir = path.join(workspaceStateDir(repoA), 'jobs');
    const rosterFile = path.join(jobsDir, 'flow-guard.roster.json');
    const mkStateJob = (id, status, target = 'flow') => ({
      id,
      target,
      status,
      pid: process.pid,
      started_at: new Date().toISOString(),
      ...(status !== 'running' ? { finished_at: new Date().toISOString() } : {}),
      spec_file: path.join(jobsDir, `${id}.spec.json`),
      result_file: path.join(jobsDir, `${id}.result.md`),
      log_file: path.join(jobsDir, `${id}.log`),
    });
    updateState((s) => {
      s.jobs.push(
        mkStateJob('flow-alive', 'running'),
        mkStateJob('flow-done', 'done'),
        mkStateJob('lead-done', 'done', 'agy')
      );
    }, repoA);
    delete process.env.COSPAN_HOME;

    const writeRoster = (flowId) =>
      fs.writeFileSync(
        rosterFile,
        JSON.stringify({
          flow_id: flowId,
          repo_root: repoA,
          owner_pid: process.pid,
          workers: { worker: { name: 'worker', target: 'agy', readonly: true } },
        })
      );

    writeRoster('flow-alive');
    const baseEnv = {
      COSPAN_FLOW_ROSTER: rosterFile,
      COSPAN_HOME: cfgDir,
      COSPAN_CONFIG_DIR: cfgDir,
    };
    const crossRepo = runFlowCospan(['flow', 'spawn', 'worker', '--prompt', 'hi'], {
      cwd: repoB,
      env: baseEnv,
    });
    assert.notEqual(crossRepo.code, 0);
    assert.match(crossRepo.stderr, /outside repository family/);

    const deadLead = runFlowCospan(['flow', 'spawn', 'worker', '--prompt', 'hi'], {
      cwd: repoA,
      env: { ...baseEnv, COSPAN_PARENT_JOB_ID: 'lead-done' },
    });
    assert.notEqual(deadLead.code, 0);
    assert.match(deadLead.stderr, /owning lead job "lead-done" is no longer running/);

    writeRoster('flow-done');
    const deadFlow = runFlowCospan(['flow', 'spawn', 'worker', '--prompt', 'hi'], {
      cwd: repoA,
      env: baseEnv,
    });
    assert.notEqual(deadFlow.code, 0);
    assert.match(deadFlow.stderr, /owning flow "flow-done" is no longer running/);
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    fs.rmSync(repoA, { recursive: true, force: true });
    fs.rmSync(repoB, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test('schema.mjs authoritative last <cospan-json> block, deep equality, and string rules', () => {
  const twoValid = extractStructuredJson(
    '<cospan-json>{"v":1}</cospan-json> revised: <cospan-json>{"v":2}</cospan-json>'
  );
  assert.deepEqual(twoValid, { ok: true, value: { v: 2 } });

  const lastBroken = extractStructuredJson(
    '<cospan-json>{"v":1}</cospan-json> oops: <cospan-json>{broken}</cospan-json>'
  );
  assert.equal(lastBroken.ok, false);

  const lastUnclosed = extractStructuredJson('```json\n{"v":1}\n```\n<cospan-json>{"v":2}');
  assert.equal(lastUnclosed.ok, false);

  const deepSchema = {
    type: 'object',
    properties: {
      fixed: { const: { a: [1, 2] } },
      choice: { enum: [{ k: 'x' }, [3, 4]] },
      code: { type: 'string', minLength: 3, maxLength: 6, pattern: '^[A-Z]+$' },
    },
  };
  assert.equal(
    validateJsonSchema({ fixed: { a: [1, 2] }, choice: { k: 'x' }, code: 'ABC' }, deepSchema).ok,
    true
  );
  const bad = validateJsonSchema(
    { fixed: { a: [1, 3] }, choice: { k: 'z' }, code: 'ab' },
    deepSchema
  );
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('expected constant')));
  assert.ok(bad.errors.some((e) => e.includes('expected one of')));
  assert.ok(bad.errors.some((e) => e.includes('length >= 3')));
  assert.ok(bad.errors.some((e) => e.includes('pattern')));

  const unsupported = validateJsonSchema({ a: 1 }, { anyOf: [{ type: 'string' }] });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.errors[0], /unsupported schema keyword "anyOf"/);
});
