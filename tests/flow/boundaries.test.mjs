import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractStructuredJson, validateJsonSchema } from '../../src/flow/schema.mjs';
import { loadState, updateState, workspaceStateDir } from '../../src/job-store.mjs';
import { callTool } from '../../src/mcp/tools.mjs';
import { BIN, makeTempGitRepo, RM_OPTS, runFlowAcw } from '../helpers/flow.mjs';

test('access preservation: .continue() readonly, --readonly, --restricted, --config', () => {
  const repo = makeTempGitRepo('acw-access-');
  const cfgDir = `${repo}-acw-cfg`;
  const prevHome = process.env.ACW_HOME;
  try {
    const flowDir = path.join(repo, '.acw', 'flows');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'access.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { agent, orchestrate } from 'acw/flow';",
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

    const roReject = runFlowAcw(['flow', 'access', '--readonly', '--prompt', 'go'], {
      cwd: repo,
    });
    assert.notEqual(roReject.code, 0);
    assert.match(roReject.stderr, /agent\(\.\.\., \{ readonly: true \}\)/);

    const customCfg = path.join(repo, 'custom-acw.json');
    fs.writeFileSync(
      customCfg,
      JSON.stringify({ mappings: { agy: { 'custom-alias': 'gemini-9-test' } } }) + '\n'
    );
    const res = runFlowAcw(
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

    process.env.ACW_HOME = cfgDir;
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
    if (prevHome === undefined) delete process.env.ACW_HOME;
    else process.env.ACW_HOME = prevHome;
    fs.rmSync(repo, RM_OPTS);
    fs.rmSync(cfgDir, RM_OPTS);
  }
});

test('MCP cwd boundary validation and flow spawn repo/owner rejection', async () => {
  const repoA = makeTempGitRepo('acw-bound-a-');
  const repoB = makeTempGitRepo('acw-bound-b-');
  const cfgDir = `${repoA}-acw-cfg`;
  const prevHome = process.env.ACW_HOME;
  try {
    const missingDir = path.join(os.tmpdir(), `acw-missing-${Date.now()}`);
    const badMissing = await callTool(BIN, 'acw_status', { cwd: missingDir });
    assert.equal(badMissing.isError, true);
    assert.match(badMissing.content[0].text, /does not exist/);

    const filePath = path.join(repoA, 'README.md');
    const badFile = await callTool(BIN, 'acw_status', { cwd: filePath });
    assert.equal(badFile.isError, true);
    assert.match(badFile.content[0].text, /not a directory/);

    const noCwd = await callTool(BIN, 'acw_status', {});
    assert.equal(noCwd.isError, true);
    assert.match(noCwd.content[0].text, /Missing required `cwd`/);

    process.env.ACW_HOME = cfgDir;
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
    delete process.env.ACW_HOME;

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
      ACW_FLOW_ROSTER: rosterFile,
      ACW_HOME: cfgDir,
      ACW_CONFIG_DIR: cfgDir,
    };
    const crossRepo = runFlowAcw(['flow', 'spawn', 'worker', '--prompt', 'hi'], {
      cwd: repoB,
      env: baseEnv,
    });
    assert.notEqual(crossRepo.code, 0);
    assert.match(crossRepo.stderr, /outside repository family/);

    const deadLead = runFlowAcw(['flow', 'spawn', 'worker', '--prompt', 'hi'], {
      cwd: repoA,
      env: { ...baseEnv, ACW_PARENT_JOB_ID: 'lead-done' },
    });
    assert.notEqual(deadLead.code, 0);
    assert.match(deadLead.stderr, /owning lead job "lead-done" is no longer running/);

    writeRoster('flow-done');
    const deadFlow = runFlowAcw(['flow', 'spawn', 'worker', '--prompt', 'hi'], {
      cwd: repoA,
      env: baseEnv,
    });
    assert.notEqual(deadFlow.code, 0);
    assert.match(deadFlow.stderr, /owning flow "flow-done" is no longer running/);
  } finally {
    if (prevHome === undefined) delete process.env.ACW_HOME;
    else process.env.ACW_HOME = prevHome;
    fs.rmSync(repoA, RM_OPTS);
    fs.rmSync(repoB, RM_OPTS);
    fs.rmSync(cfgDir, RM_OPTS);
  }
});

test('schema.mjs authoritative last <acw-json> block, deep equality, and string rules', () => {
  const twoValid = extractStructuredJson(
    '<acw-json>{"v":1}</acw-json> revised: <acw-json>{"v":2}</acw-json>'
  );
  assert.deepEqual(twoValid, { ok: true, value: { v: 2 } });

  const lastBroken = extractStructuredJson(
    '<acw-json>{"v":1}</acw-json> oops: <acw-json>{broken}</acw-json>'
  );
  assert.equal(lastBroken.ok, false);

  const lastUnclosed = extractStructuredJson('```json\n{"v":1}\n```\n<acw-json>{"v":2}');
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
