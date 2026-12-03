import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { settleFlowDescendants } from '../../src/commands/lifecycle.mjs';
import { agent } from '../../src/flow/primitives.mjs';
import { validateJsonSchema } from '../../src/flow/schema.mjs';
import { loadState, updateState, workspaceStateDir } from '../../src/job-store.mjs';
import { FLOW_MCP_TOOL, runFlowMcpTool } from '../../src/mcp/flow-tool.mjs';
import { callTool } from '../../src/mcp/tools.mjs';
import { clearRepoFamilyCaches, gitCommonDir, repoIndexFilePath } from '../../src/repo-family.mjs';
import { wireWorkerCancelSignal } from '../../src/worker-shared.mjs';
import { BIN, FAKE_FLOW_CLI, makeTempGitRepo, runFlowCospan } from '../helpers/flow.mjs';

test('finishJob keeps launch order and ID-less wait stays pinned to latest job', async () => {
  const repo = makeTempGitRepo('cospan-wait-pin-');
  const cfgDir = `${repo}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  try {
    const startA = runFlowCospan(
      ['send', '--to', 'agy', '--readonly', '--json', '--prompt', 'TRIGGER_HANG_STEP'],
      { cwd: repo }
    );
    assert.equal(startA.code, 0, startA.stderr);
    const idA = JSON.parse(startA.stdout).job_id;

    const startB = runFlowCospan(
      ['send', '--to', 'agy', '--readonly', '--json', '--prompt', 'TRIGGER_HANG_STEP'],
      { cwd: repo }
    );
    assert.equal(startB.code, 0, startB.stderr);
    const idB = JSON.parse(startB.stdout).job_id;

    try {
      // Launch ID-less wait (targets latest-launched B); cancel A mid-wait so A finishes first!
      const waitChild = spawn(process.execPath, [BIN, 'wait', '--timeout', '1200ms'], {
        cwd: repo,
        env: {
          ...process.env,
          COSPAN_BIN: BIN,
          AGY_BIN: FAKE_FLOW_CLI,
          COSPAN_HOME: cfgDir,
          COSPAN_CONFIG_DIR: cfgDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      waitChild.stdout.on('data', (c) => (out += c.toString('utf8')));
      const closed = new Promise((resolve) => waitChild.once('close', resolve));

      await new Promise((r) => setTimeout(r, 250));
      assert.equal(runFlowCospan(['cancel', idA], { cwd: repo }).code, 0);

      const exitCode = await closed;
      assert.equal(exitCode, 2, `expected ID-less wait to stay pinned to running B, got: ${out}`);
      assert.equal(JSON.parse(out).job_id, idB);

      process.env.COSPAN_HOME = cfgDir;
      const ids = (loadState(repo).jobs || []).map((j) => j.id);
      assert.deepEqual(ids, [idA, idB], 'state.jobs must remain in launch order');
    } finally {
      runFlowCospan(['cancel', idA], { cwd: repo });
      runFlowCospan(['cancel', idB], { cwd: repo });
    }
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test('upfront schema validation, schema: false, cwd worktree override, and MCP restricted', () => {
  assert.throws(
    () => agent('codex/gpt-6.2-sol', { schema: { anyOf: [{ type: 'string' }] } }),
    /Invalid schema definition.*unsupported schema keyword "anyOf"/
  );
  assert.equal(FLOW_MCP_TOOL.inputSchema.properties.restricted?.type, 'boolean');

  const repo = makeTempGitRepo('cospan-upfront-');
  const wtDir = path.join(os.tmpdir(), `cospan-wt-cwd-${Date.now()}`);
  const cfgDir = `${repo}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  try {
    assert.equal(
      spawnSync('git', ['worktree', 'add', '-q', '-b', 'wt-cwd', wtDir], { cwd: repo }).status,
      0
    );
    const checkFlow = path.join(repo, 'check.mjs');
    fs.writeFileSync(
      checkFlow,
      [
        "import assert from 'node:assert/strict';",
        "import { agent } from 'cospan/flow';",
        `const wtPath = ${JSON.stringify(wtDir)};`,
        "const coder = agent('agy/gemini-4-hydrogen');",
        "const presetFalse = agent('codex/gpt-6.2-sol', { readonly: true, schema: false });",
        "const normal = agent('codex/gpt-6.2-sol', { readonly: true });",
        'export default async ({ prompt }) => {',
        '  await assert.rejects(',
        '    () => normal.run(prompt, { schema: { oneOf: [{ type: "string" }] } }),',
        '    /Invalid schema definition.*oneOf/',
        '  );',
        '  await assert.rejects(() => presetFalse.run(prompt), /Structured output validation/);',
        '  await assert.rejects(',
        '    () => normal.run(prompt, { schema: false }),',
        '    /Structured output validation/',
        '  );',
        "  const wtSession = await coder.run('CODER_DEV_TASK', { cwd: wtPath });",
        '  assert.equal(wtSession.cwd, wtPath);',
        "  assert.equal(wtSession.touches('src/feature.js'), true);",
        '  assert.match(wtSession.diff, /feat-v0/);',
        '  return "CHECKS_OK";',
        '};',
      ].join('\n')
    );
    const res = runFlowCospan(['flow', checkFlow, '--foreground', '--prompt', 'go'], { cwd: repo });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /CHECKS_OK/);
    assert.equal(
      fs.existsSync(path.join(repo, 'src', 'feature.js')),
      false,
      'worktree cwd override must not write to main repo'
    );
    assert.equal(fs.existsSync(path.join(wtDir, 'src', 'feature.js')), true);
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    spawnSync('git', ['worktree', 'remove', '--force', wtDir], { cwd: repo });
    fs.rmSync(wtDir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test('owner watchdog, corrupt sibling teardown error, and absolute --config', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-watchdog-'));
  const repo = makeTempGitRepo('cospan-teardown-');
  const wtDir = path.join(os.tmpdir(), `cospan-wt-${Date.now()}`);
  const cfgDir = `${repo}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  try {
    // 1. Owner-death watchdog fires on dead PID and mismatched identity
    const specFile = path.join(tmp, 'w.spec.json');
    const gDead = wireWorkerCancelSignal(specFile, null, {
      ownerPid: 999999,
      isPidAlive: () => false,
    });
    gDead.checkCancel();
    assert.equal(gDead.controller.signal.aborted, true, 'dead ownerPid must abort');
    gDead.dispose();

    const gReused = wireWorkerCancelSignal(specFile, null, {
      ownerPid: 4242,
      ownerIdentity: { pid: 4242, born: 'orig-time' },
      isPidAlive: () => true,
      getProcessIdentity: () => ({ pid: 4242, born: 'reused-time' }),
      platform: 'darwin',
    });
    gReused.checkCancel();
    assert.equal(gReused.controller.signal.aborted, true, 'reused owner PID must abort');
    gReused.dispose();

    // 2. Sibling worktree with corrupt state.json fails teardown settlement honestly
    const wtAdd = spawnSync('git', ['worktree', 'add', '-q', '-b', 'wt-corrupt', wtDir], {
      cwd: repo,
    });
    assert.equal(wtAdd.status, 0);
    process.env.COSPAN_HOME = cfgDir;
    clearRepoFamilyCaches();
    // Missing state.json in worktree is valid empty -> ok: true
    assert.equal((await settleFlowDescendants('flow-x', repo, 100)).ok, true);
    // Corrupt existing state.json in worktree -> ok: false
    const wtStateFile = path.join(workspaceStateDir(wtDir), 'state.json');
    fs.writeFileSync(wtStateFile, '{corrupt json!!!');
    const badSettle = await settleFlowDescendants('flow-x', repo, 100);
    assert.equal(badSettle.ok, false);
    assert.ok(badSettle.failed.some((e) => e.error.includes('unreadable trajectory state')));
    fs.unlinkSync(wtStateFile);

    // 3. Relative --config resolves once to absolute path + explicit flow_specifier preserved
    const relCfg = path.join(repo, 'rel-cfg.json');
    fs.writeFileSync(relCfg, '{}\n');
    const customDir = path.join(repo, 'custom');
    fs.mkdirSync(customDir, { recursive: true });
    const blockedFlow = path.join(customDir, 'my-blocked.mjs');
    fs.writeFileSync(
      blockedFlow,
      'export default async () => ({ blocked: true, text: "HALTED" });\n'
    );
    const runRes = runFlowCospan(
      ['flow', './custom/my-blocked.mjs', '--config', 'rel-cfg.json', '--json', '--prompt', 'go'],
      { cwd: repo }
    );
    assert.equal(runRes.code, 0, runRes.stderr);
    const { flow_id: flowId } = JSON.parse(runRes.stdout);
    const waitRes = runFlowCospan(['wait', flowId, '--timeout', '10s'], { cwd: repo });
    assert.equal(waitRes.code, 5);
    const flowJob = (loadState(repo).jobs || []).find((j) => j.id === flowId);
    const specOnDisk = JSON.parse(fs.readFileSync(flowJob.spec_file, 'utf8'));
    assert.equal(
      fs.realpathSync.native(specOnDisk.explicit_config_path),
      fs.realpathSync.native(path.resolve(repo, 'rel-cfg.json'))
    );
    const obs = JSON.parse(runFlowCospan(['observe', flowId], { cwd: repo }).stdout);
    assert.ok(
      obs.recovery.rerun.includes(path.join('custom', 'my-blocked.mjs')),
      'rerun must keep explicit .mjs path'
    );
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    spawnSync('git', ['worktree', 'remove', '--force', wtDir], { cwd: repo });
    fs.rmSync(wtDir, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test('flow spawn checks cancel marker & live git common-dir (ignoring stale repo-index)', () => {
  const repoA = makeTempGitRepo('cospan-live-a-');
  const repoB = makeTempGitRepo('cospan-live-b-');
  const cfgDir = `${repoA}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  try {
    process.env.COSPAN_HOME = cfgDir;
    const jobsDir = path.join(workspaceStateDir(repoA), 'jobs');
    const specFile = path.join(jobsDir, 'flow-live.spec.json');
    fs.writeFileSync(specFile, '{}\n');
    updateState((s) => {
      s.jobs.push({
        id: 'flow-live',
        target: 'flow',
        status: 'running',
        pid: process.pid,
        started_at: new Date().toISOString(),
        spec_file: specFile,
        result_file: path.join(jobsDir, 'flow-live.result.md'),
        log_file: path.join(jobsDir, 'flow-live.log'),
      });
    }, repoA);

    // Poison repo-index.json with repoB to prove flow spawn uses live git common-dir, not index!
    const indexFile = repoIndexFilePath(gitCommonDir(repoA));
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    fs.writeFileSync(
      indexFile,
      JSON.stringify({
        common_git_dir: gitCommonDir(repoA),
        trajectories: [{ workspace_root: repoB, trajectory_dir: workspaceStateDir(repoB) }],
      })
    );
    delete process.env.COSPAN_HOME;

    const rosterFile = path.join(jobsDir, 'flow-live.roster.json');
    fs.writeFileSync(
      rosterFile,
      JSON.stringify({
        flow_id: 'flow-live',
        repo_root: repoA,
        owner_pid: process.pid,
        workers: { worker: { name: 'worker', target: 'agy', readonly: true } },
      })
    );
    const env = { COSPAN_FLOW_ROSTER: rosterFile, COSPAN_HOME: cfgDir, COSPAN_CONFIG_DIR: cfgDir };
    const poisoned = runFlowCospan(['flow', 'spawn', 'worker', '--prompt', 'hi'], {
      cwd: repoB,
      env,
    });
    assert.notEqual(poisoned.code, 0);
    assert.match(poisoned.stderr, /outside repository family/);

    // Creating .cancel marker on running flow immediately rejects spawn
    fs.writeFileSync(`${specFile}.cancel`, new Date().toISOString());
    const canceling = runFlowCospan(['flow', 'spawn', 'worker', '--prompt', 'hi'], {
      cwd: repoA,
      env,
    });
    assert.notEqual(canceling.code, 0);
    assert.match(canceling.stderr, /cancellation is in progress/);
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    fs.rmSync(repoA, { recursive: true, force: true });
    fs.rmSync(repoB, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test('schema boolean & object additionalProperties, upfront checks, MCP guards', async () => {
  assert.equal(validateJsonSchema(123, true).ok, true);
  assert.equal(validateJsonSchema(123, false).ok, false);

  const objSchema = {
    type: 'object',
    properties: { ok: { type: 'boolean' }, forbidden: false },
    additionalProperties: { type: 'integer' },
  };
  assert.equal(validateJsonSchema({ ok: true, count: 5 }, objSchema).ok, true);
  assert.equal(validateJsonSchema({ ok: true, forbidden: 1 }, objSchema).ok, false);
  assert.equal(validateJsonSchema({ ok: true, extra: 'bad' }, objSchema).ok, false);

  // Upfront schema check fails even when optional property with unsupported keyword is absent!
  const hiddenUnsupported = {
    type: 'object',
    properties: { unused: { oneOf: [{ type: 'string' }] } },
  };
  const check = validateJsonSchema({}, hiddenUnsupported);
  assert.equal(check.ok, false);
  assert.match(check.errors[0], /unsupported schema keyword "oneOf"/);

  // MCP cospan_flow rejects flag-like flow names and non-launch stdout
  const repo = makeTempGitRepo('cospan-mcp-guard-');
  try {
    const flagRes = await callTool(BIN, 'cospan_flow', {
      cwd: repo,
      flow: '--help',
      prompt: 'hi',
    });
    assert.equal(flagRes.isError, true);
    assert.match(flagRes.content[0].text, /invalid flow specifier/);

    const fakeRun = async () => ({ exitCode: 0, stdout: 'Usage: help text', stderr: '' });
    const fakeFmt = (r, isError) => ({ isError, content: [{ type: 'text', text: r.stdout }] });
    const spoofRes = await runFlowMcpTool(
      fakeRun,
      fakeFmt,
      BIN,
      { flow: 'demo', prompt: 'hi' },
      repo,
      null
    );
    assert.equal(spoofRes.isError, true, 'exit 0 without JSON job_id/flow_id must be isError');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('cospan flow --wait, dirty-file turnDiff/touches, and flag rejection', () => {
  const repo = makeTempGitRepo('cospan-flow-wait-');
  const cfgDir = `${repo}-cospan-cfg`;
  try {
    // Commit src/feature.js, then leave it dirty (` M`) before launching the flow
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'feature.js'), 'export const feature = "committed";\n');
    spawnSync('git', ['add', 'src/feature.js'], { cwd: repo });
    spawnSync('git', ['commit', '-q', '-m', 'add feature.js'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'src', 'feature.js'), 'export const feature = "pre-dirty";\n');

    const flowPath = path.join(repo, 'quick.mjs');
    fs.writeFileSync(
      flowPath,
      [
        "import assert from 'node:assert/strict';",
        "import { agent, refine } from 'cospan/flow';",
        "const coder = agent('agy/gemini-4-hydrogen');",
        "const reviewer = agent('codex/gpt-6.2-sol', { readonly: true });",
        'export default async () => {',
        "  let session = await coder.run('CODER_DEV_TASK', { stage: 'dev' });",
        "  assert.equal(session.touches('src/feature.js'), true);",
        '  assert.match(session.turnDiff, /feat-v0/);',
        '  session = await refine(session, {',
        '    evaluator: reviewer,',
        "    criteria: 'SIMPLIFY_CRITERIA',",
        '    maxRounds: 2,',
        "    stage: 'review',",
        '  });',
        '  assert.equal(session.passed, true);',
        "  assert.equal(session.touches('src/feature.js'), true);",
        '  assert.match(session.turnDiff, /SIMPLE_V3/);',
        '  return `INLINE_FLOW_OK: rounds=${session.rounds}`;',
        '};',
      ].join('\n')
    );

    const badJson = runFlowCospan(['flow', flowPath, '--wait', '--json', '--prompt', 'hi'], {
      cwd: repo,
    });
    assert.notEqual(badJson.code, 0);
    assert.match(badJson.stderr, /cannot combine `--wait` and `--json`/);

    const badFg = runFlowCospan(['flow', flowPath, '--wait', '--foreground', '--prompt', 'hi'], {
      cwd: repo,
    });
    assert.notEqual(badFg.code, 0);
    assert.match(badFg.stderr, /cannot combine `--wait` and `--foreground`/);

    const ok = runFlowCospan(['flow', flowPath, '--wait', '--prompt', 'Check inline wait'], {
      cwd: repo,
    });
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stderr, /\[cospan\] flow flow-.* started/);
    assert.match(ok.stdout, /INLINE_FLOW_OK: rounds=1/);
    assert.match(ok.stdout, /\[cospan flow profile:/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});
