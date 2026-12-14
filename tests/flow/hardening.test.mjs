import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  cancelJobTree,
  collectTransitiveDescendants,
  hasRunningDescendants,
} from '../../src/runtime/jobs/tree.mjs';
import { ensureFlowImportHook, loadFlowRunner } from '../../src/runtime/flow/loader.mjs';
import { agent, orchestrate } from '../../src/runtime/flow/primitives.mjs';
import { readFinishedTurnText, runWithFlowContext } from '../../src/runtime/flow/runtime.mjs';
import { createFlowTrace, traceFilePath } from '../../src/runtime/flow/trace.mjs';
import {
  finishJob,
  loadState,
  updateState,
  workspaceStateDir,
} from '../../src/runtime/jobs/store.mjs';
import { cancelBoardJob } from '../../src/hosts/sidebar/state.mjs';
import { makeTempGitRepo, rmFlowDir, ROOT_DIR, runFlowCospan } from '../helpers/flow.mjs';

test('lazy node:module import hook & clear error when register is unavailable', async () => {
  const loaderSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'runtime', 'flow', 'loader.mjs'),
    'utf8'
  );
  assert.doesNotMatch(loaderSrc, /import\s+\{[^}]*register[^}]*\}\s+from\s+['"]node:module['"]/);
  const cliSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'cli.mjs'), 'utf8');
  assert.doesNotMatch(cliSrc, /import\s+\{[^}]*cmdFlow[^}]*\}\s+from\s+['"]\.\/cli\/flow/);

  await assert.rejects(
    () => ensureFlowImportHook({ loadModule: async () => ({}), force: true }),
    /Node\.js >= 20\.6/
  );

  const repo = makeTempGitRepo('cospan-native-load-');
  try {
    const dir = path.join(repo, 'native-flow');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'prompt.md'), "Don't break apostrophes.\n");
    fs.writeFileSync(path.join(dir, 'note.txt'), 'NATIVE_TXT_TEXT');
    fs.writeFileSync(
      path.join(dir, 'helper.mjs'),
      "import note from './note.txt';\nexport const tag = () => note;\n"
    );
    const entry = path.join(dir, 'flow.mjs');
    fs.writeFileSync(
      entry,
      [
        "import { agent } from 'cospan/flow';",
        "import md from './prompt.md';",
        "import { tag } from './helper.mjs';",
        'export default async () => `${typeof agent}:${md.trim()}:${tag()}`;',
      ].join('\n')
    );
    const fn = await loadFlowRunner(entry);
    assert.equal(await fn(), "function:Don't break apostrophes.:NATIVE_TXT_TEXT");
  } finally {
    rmFlowDir(repo);
  }

  const helpRes = runFlowCospan(['--help'], { cwd: ROOT_DIR });
  assert.equal(helpRes.code, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /--restricted.*propagates restricted target permissions/);
});

test('finishJob commit order, readFinishedTurnText guard, and 55-child retention', () => {
  assert.throws(
    () =>
      readFinishedTurnText(
        { id: 'agy-missing', target: 'agy', result_file: '/nonexistent/missing.result.md' },
        'done'
      ),
    /without a result file/
  );

  const repo = makeTempGitRepo('cospan-retain-');
  const cfgDir = `${repo}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = cfgDir;
  try {
    const jobsDir = path.join(workspaceStateDir(repo), 'jobs');
    fs.writeFileSync(path.join(cfgDir, 'config.json'), '{"maxRetainedJobs":50}\n');
    const mkJob = (id, target, startedAt) => ({
      id,
      target,
      status: 'running',
      pid: process.pid,
      started_at: startedAt,
      spec_file: path.join(jobsDir, `${id}.spec.json`),
      result_file: path.join(jobsDir, `${id}.result.md`),
      log_file: path.join(jobsDir, `${id}.log`),
    });

    const parentId = 'flow-parent-001';
    const parent = mkJob(parentId, 'flow', '2026-11-25T00:00:00.000Z');
    fs.writeFileSync(parent.spec_file, '{}\n');
    const traceFile = traceFilePath(parentId, repo);
    fs.writeFileSync(traceFile, JSON.stringify({ flowId: parentId, steps: [] }) + '\n');
    updateState((s) => s.jobs.push(parent), repo);

    // Force pruning with the configured limit while the parent is still running.
    for (let i = 1; i <= 55; i++) {
      const cid = `agy-child-${String(i).padStart(2, '0')}`;
      const child = mkJob(cid, 'agy', `2026-11-25T00:00:${String(i % 60).padStart(2, '0')}.000Z`);
      child.flow_id = parentId;
      child.parent_job_id = parentId;
      fs.writeFileSync(child.spec_file, '{}\n');
      updateState((s) => s.jobs.push(child), repo);
      finishJob(cid, `child ${i}\n`, { status: 'done' }, repo);
    }
    const duringFlow = loadState(repo).jobs;
    assert.equal(duringFlow.length, 51);
    assert.equal(duringFlow.find((j) => j.id === parentId)?.status, 'running');
    assert.equal(fs.existsSync(path.join(jobsDir, 'agy-child-01.result.md')), false);

    let statusExistedDuringBuild = null;
    finishJob(
      parentId,
      () => {
        statusExistedDuringBuild = fs.existsSync(`${parent.result_file}.status.json`);
        return 'PARENT_DELIVERABLE_OK\n';
      },
      { status: 'done' },
      repo
    );
    assert.equal(statusExistedDuringBuild, false);

    const finalJobs = loadState(repo).jobs;
    const survived = finalJobs.find((j) => j.id === parentId);
    assert.ok(survived, 'parent flow must survive completion after 55 children');
    assert.equal(survived.status, 'done');
    assert.equal(fs.existsSync(parent.result_file), true, 'parent .result.md must survive');
    assert.equal(fs.existsSync(traceFile), true, 'parent .trace.json must survive');
    assert.match(fs.readFileSync(parent.result_file, 'utf8'), /PARENT_DELIVERABLE_OK/);
    assert.equal(finalJobs.length, 50);
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('flow timeout covers import, closes admission, and cleans stray children', async () => {
  const repo = makeTempGitRepo('cospan-deadline-');
  const cfgDir = `${repo}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  try {
    // 1. Direct closed-admission check for agent.run() & orchestrate() without trace append
    const closedTrace = createFlowTrace({ flowId: 'flow-closed', flowName: 'closed' });
    const closedCtx = {
      flowId: 'flow-closed',
      flowName: 'closed',
      cwd: repo,
      root: repo,
      closed: true,
      signal: null,
      trace: closedTrace,
      rosterFiles: new Set(),
    };
    const preset = agent('agy/gemini-4-neon', { readonly: true });
    await runWithFlowContext(closedCtx, async () => {
      await assert.rejects(() => preset.run('should reject'), /closed or canceled/);
      await assert.rejects(
        () => orchestrate('should reject', { lead: preset, workers: { w: preset } }),
        /closed or canceled/
      );
    });
    assert.equal(closedTrace.steps.length, 0);

    // 2. Hanging top-level await during module import is bounded by --timeout
    const hangImport = path.join(repo, 'hang-import.mjs');
    fs.writeFileSync(
      hangImport,
      'await new Promise(() => {});\nexport default async () => "NEVER";\n'
    );
    const toRes = runFlowCospan(
      ['flow', hangImport, '--foreground', '--timeout', '600ms', '--prompt', 'go'],
      { cwd: repo }
    );
    assert.equal(toRes.code, 3, toRes.stdout);
    assert.match(toRes.stdout, /Flow timed out after 600ms/);

    // 3. Stray background child + late timer firing after flow returns
    const strayFlow = path.join(repo, 'stray-child.mjs');
    fs.writeFileSync(
      strayFlow,
      [
        "import { agent } from 'cospan/flow';",
        "const slow = agent('agy/gemini-4-neon', { readonly: true });",
        'export default async () => {',
        "  const stray = slow.run('TRIGGER_HANG_STEP', { stage: 'stray' });",
        '  stray.catch(() => {});',
        '  await new Promise((r) => setTimeout(r, 250));',
        '  setTimeout(() => { slow.run("PROSE_TASK", { stage: "late" }).catch(() => {}); }, 20);',
        '  return "EARLY_RETURN_OK";',
        '};',
      ].join('\n')
    );
    const strayRes = runFlowCospan(['flow', strayFlow, '--foreground', '--prompt', 'go'], {
      cwd: repo,
    });
    assert.equal(strayRes.code, 0, strayRes.stderr);
    assert.match(strayRes.stdout, /EARLY_RETURN_OK/);

    process.env.COSPAN_HOME = cfgDir;
    const jobs = loadState(repo).jobs || [];
    const strayChild = jobs.find((j) => j.flow_stage === 'stray');
    const lateChild = jobs.find((j) => j.flow_stage === 'late');
    assert.ok(strayChild, 'expected stray child to have launched');
    assert.equal(strayChild.status, 'canceled', 'stray child must be canceled on flow finish');
    assert.equal(lateChild, undefined, 'late callback after flow close must not spawn jobs');
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('transitive cancellation skips reused PIDs and still cancels live descendants', async () => {
  const repo = makeTempGitRepo('cospan-trans-');
  const cfgDir = `${repo}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = cfgDir;
  try {
    const jobsDir = path.join(workspaceStateDir(repo), 'jobs');
    const mk = (id, fields) => {
      const specFile = path.join(jobsDir, `${id}.spec.json`);
      fs.writeFileSync(specFile, '{}\n');
      return {
        id,
        target: 'agy',
        status: 'running',
        pid: process.pid,
        started_at: new Date().toISOString(),
        spec_file: specFile,
        result_file: path.join(jobsDir, `${id}.result.md`),
        log_file: path.join(jobsDir, `${id}.log`),
        ...fields,
      };
    };
    updateState((s) => {
      s.jobs.push(
        mk('flow-1', { target: 'flow', flow_id: 'flow-1', status: 'done' }),
        mk('lead-1', { flow_id: 'flow-1', parent_job_id: 'flow-1', status: 'done' }),
        mk('worker-1', {
          flow_id: 'flow-1',
          parent_job_id: 'lead-1',
          worker_identity: { pid: process.pid, born: 'unknown' },
        }),
        mk('grand-1', {
          flow_id: 'nested-flow',
          parent_job_id: 'worker-1',
          worker_identity: { pid: process.pid, born: 'ticks:10' },
        })
      );
    }, repo);

    const descIds = collectTransitiveDescendants('lead-1', repo)
      .map(({ job }) => job.id)
      .sort();
    assert.deepEqual(descIds, ['grand-1', 'worker-1']);
    assert.equal(hasRunningDescendants('lead-1', repo), true);

    const result = cancelJobTree('lead-1', repo, {
      getProcessIdentity: (pid) => ({ pid, born: 'ticks:11' }),
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.descendants, ['worker-1']);
    assert.equal(fs.existsSync(path.join(jobsDir, 'worker-1.spec.json.cancel')), true);
    assert.equal(fs.existsSync(path.join(jobsDir, 'grand-1.spec.json.cancel')), false);
    const grand = loadState(repo).jobs.find((j) => j.id === 'grand-1');
    assert.equal(grand.status, 'error');
    assert.equal(grand.reason, 'worker_pid_reused');

    const boardRes = await cancelBoardJob(repo, 'lead-1', { waitMs: 0 });
    assert.equal(boardRes.ok, false);
    assert.notEqual(boardRes.status, 'canceled');
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('Flow surfaces a reused child PID without reporting incomplete teardown', () => {
  const repo = makeTempGitRepo('cospan-reused-child-');
  try {
    const jobs = pathToFileURL(path.join(ROOT_DIR, 'src/runtime/jobs/')).href;
    const worker = path.join(repo, 'stale-worker.mjs');
    // Publish the still-live parent PID with a different creation time, then exit.
    fs.writeFileSync(
      worker,
      `
      import { waitForJobRecord } from '${jobs}worker-shared.mjs';
      import { updateJob, repoRoot } from '${jobs}store.mjs';
      import { processIdentity } from '${jobs}process-tree.mjs';
      const id = process.argv[3];
      const root = repoRoot();
      await waitForJobRecord(id, root);
      const pid = process.ppid;
      const ticks = processIdentity(pid).born.startsWith('ticks:');
      const born = ticks ? 'ticks:0' : '2000-01-01T00:00:00Z';
      updateJob(id, { pid, worker_identity: { pid, born } }, root);
    `
    );
    const entry = path.join(repo, 'stale.mjs');
    fs.writeFileSync(
      entry,
      `
      import { agent } from 'cospan/flow';
      export default () => agent('agy/neon', { readonly: true }).run('test');
    `
    );
    const res = runFlowCospan(
      ['flow', entry, '--foreground', '--timeout', '20s', '--prompt', 'go'],
      {
        cwd: repo,
        env: { COSPAN_BIN: worker },
      }
    );
    assert.equal(res.code, 3, res.stderr);
    assert.match(res.stdout, /"reason": "worker_pid_reused"/);
    assert.doesNotMatch(res.stdout, /incomplete_teardown/);
  } finally {
    rmFlowDir(repo);
    rmFlowDir(repo + '-cospan-cfg');
  }
});
