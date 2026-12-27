import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply as applyDshPlugin } from '../../dsh/index.mjs';
import { installForAgyHost } from '../../src/hosts/install/installer.mjs';
import { updateState } from '../../src/runtime/jobs/store.mjs';
import {
  cancelBoardJob,
  deleteBoardJob,
  listWorkspaceBoard,
  readBoardJobDetail,
} from '../../src/hosts/sidebar/state.mjs';
import { listGlobalRepos } from '../../src/hosts/sidebar/global-index.mjs';
import { workspaceTrajectoryDir } from '../../src/runtime/targets/config.mjs';
import { startSidecarServer } from '../../src/hosts/sidebar/sidecar-server.mjs';
import { buildDshClientBundle, syncDshClient } from '../../src/hosts/install/dsh-client-sync.mjs';
import { FAKE_FILES, ROOT_DIR } from '../helpers/paths.mjs';
import {
  loadDshClientModule,
  runCospanInHome,
  seedTrajectory,
  withTempWorkspace,
} from '../helpers/sidebar.mjs';

const { codex: FAKE_CODEX } = FAKE_FILES;

test('sidebar-state queries board, caller attribution, legacy jobs, and safe cancel', async () => {
  await withTempWorkspace(async ({ repo, home }) => {
    // 1. Insert a legacy job without caller_host / caller_session_id
    const legacyResult = path.join(home, 'legacy.result.md');
    fs.writeFileSync(legacyResult, 'Legacy output\n');
    updateState((state) => {
      state.jobs.push({
        id: 'codex-legacy-001',
        target: 'codex',
        status: 'done',
        readonly: true,
        model: 'gpt-6.2-sol',
        started_at: '2026-01-01T00:00:00.000Z',
        finished_at: '2026-01-01T00:00:05.000Z',
        result_file: legacyResult,
        log_file: path.join(home, 'legacy.log'),
      });
    }, repo);

    // 2. Launch a finished job with Antigravity caller session attribution
    const sendDone = runCospanInHome(
      ['send', '--to', 'agy', '--readonly', '--json', '--prompt', 'Audit sidebar module'],
      {
        cwd: repo,
        home,
        env: { COSPAN_CALLER_HOST: 'agy', ANTIGRAVITY_CONVERSATION_ID: 'conv-alpha' },
      }
    );
    assert.equal(sendDone.code, 0, sendDone.stderr);
    const doneId = JSON.parse(sendDone.stdout).job_id;
    const waitDone = runCospanInHome(['wait', doneId, '--timeout', '10s'], { cwd: repo, home });
    assert.equal(waitDone.code, 0, waitDone.stderr);

    // 3. Launch a running hanging job for another session to verify sort order & safe cancel
    const sendHang = runCospanInHome(
      ['send', '--to', 'codex', '--json', '--prompt', 'Long running task'],
      {
        cwd: repo,
        home,
        env: {
          FAKE_CODEX_HANG: '1',
          COSPAN_CALLER_HOST: 'dsh',
          COSPAN_CALLER_SESSION_ID: 'dsh-sess-2',
        },
      }
    );
    assert.equal(sendHang.code, 0, sendHang.stderr);
    const hangId = JSON.parse(sendHang.stdout).job_id;

    // Query via file:// URI
    const board = listWorkspaceBoard(pathToFileURL(repo).href, { callerSessionId: 'conv-alpha' });
    assert.equal(fs.realpathSync.native(board.workspace), fs.realpathSync.native(repo));
    assert.equal(board.caller_session_id, 'conv-alpha');
    assert.equal(board.jobs.length, 3);
    // Running job sorts first, then newest finished (doneId), then older legacy job
    assert.equal(board.jobs[0].id, hangId);
    assert.equal(board.jobs[0].status, 'running');
    assert.equal(board.jobs[0].caller_host, 'dsh');
    assert.equal(board.jobs[0].caller_match, false);

    const matchedJob = board.jobs.find((j) => j.id === doneId);
    assert.equal(matchedJob.caller_host, 'agy');
    assert.equal(matchedJob.caller_session_id, 'conv-alpha');
    assert.equal(matchedJob.caller_match, true);
    assert.match(matchedJob.prompt_preview, /Audit sidebar module/);
    assert.equal(matchedJob.has_result, true);

    const legacyJob = board.jobs.find((j) => j.id === 'codex-legacy-001');
    assert.equal(legacyJob.caller_host, null);
    assert.equal(legacyJob.caller_session_id, null);
    assert.equal(legacyJob.caller_match, false);

    // Detail view + missing job safety
    const detail = readBoardJobDetail(repo, doneId);
    assert.equal(detail.ok, true);
    assert.match(detail.result_text, /Audit sidebar module/);
    assert.equal(detail.diagnostics.job_id, doneId);
    assert.equal(readBoardJobDetail(repo, 'missing-job').ok, false);

    // Flow jobs carry a bounded graph: the plan scanned from flow_file plus trace steps.
    const flowFile = path.join(home, 'flow.mjs');
    const flowSpec = path.join(home, 'flow-board-001.spec.json');
    fs.writeFileSync(
      flowFile,
      "import { agent } from 'cospan/flow';\nconst a = agent('codex/gpt-6.2-sol');\n" +
        "export default ({ prompt }) => a.run(prompt, { stage: 'review' });\n"
    );
    fs.writeFileSync(flowSpec, JSON.stringify({ prompt: 'Flow task', flow_file: flowFile }));
    fs.writeFileSync(
      path.join(home, 'flow-board-001.trace.json'),
      JSON.stringify({ steps: [{ stage: 'review', jobId: doneId, status: 'done' }] })
    );
    updateState((state) => {
      state.jobs.push({
        id: 'flow-board-001',
        target: 'flow',
        model: 'review',
        status: 'done',
        started_at: '2026-01-01T00:00:00.000Z',
        finished_at: '2026-01-01T00:00:09.000Z',
        spec_file: flowSpec,
      });
    }, repo);
    const flowDetail = readBoardJobDetail(repo, 'flow-board-001');
    assert.equal(flowDetail.flow_graph.plan[0][0].name, 'review');
    assert.equal(flowDetail.flow_graph.steps[0].job_id, doneId);
    assert.equal(detail.flow_graph, undefined);

    // Safe cancel never exits process on missing or running jobs
    const missingCancel = await cancelBoardJob(repo, 'does-not-exist');
    assert.equal(missingCancel.ok, false);

    const cancelRes = await cancelBoardJob(repo, hangId);
    assert.equal(cancelRes.ok, true);
    assert.equal(cancelRes.status, 'canceled');
    const idempotentCancel = await cancelBoardJob(repo, hangId);
    assert.equal(idempotentCancel.ok, true);
    assert.equal(idempotentCancel.status, 'canceled');
  });
});

test('deleteBoardJob refuses running jobs and removes jobs, flows, and placeholders', async () => {
  await withTempWorkspace(async ({ repo, home }) => {
    const legacyResult = path.join(home, 'legacy.result.md');
    const flowSpec = path.join(home, 'flow-del-001.spec.json');
    const flowTrace = path.join(home, 'flow-del-001.trace.json');
    const childResult = path.join(home, 'flow-child-001.result.md');
    for (const [f, body] of [
      [legacyResult, 'Legacy output\n'],
      [flowSpec, '{"prompt":"Flow task"}\n'],
      [flowTrace, '{"steps":[]}\n'],
      [childResult, 'child out\n'],
    ]) {
      fs.writeFileSync(f, body);
    }
    const sendHang = runCospanInHome(['send', '--to', 'codex', '--json', '--prompt', 'Running'], {
      cwd: repo,
      home,
      env: { FAKE_CODEX_HANG: '1' },
    });
    assert.equal(sendHang.code, 0, sendHang.stderr);
    const hangId = JSON.parse(sendHang.stdout).job_id;
    updateState((state) => {
      state.jobs.push(
        {
          id: 'codex-legacy-001',
          target: 'codex',
          status: 'done',
          started_at: '2026-01-01T00:00:00.000Z',
          finished_at: '2026-01-01T00:00:05.000Z',
          result_file: legacyResult,
        },
        {
          id: 'flow-del-001',
          target: 'flow',
          model: 'review',
          status: 'done',
          started_at: '2026-01-01T00:00:00.000Z',
          finished_at: '2026-01-01T00:00:09.000Z',
          spec_file: flowSpec,
        },
        {
          id: 'flow-child-001',
          target: 'codex',
          status: 'done',
          flow_id: 'flow-del-001',
          parent_job_id: 'flow-del-001',
          started_at: '2026-01-01T00:00:01.000Z',
          finished_at: '2026-01-01T00:00:05.000Z',
          result_file: childResult,
        },
        {
          id: 'orphan-child-001',
          target: 'agy',
          status: 'done',
          flow_id: 'flow-evicted-001',
          parent_job_id: 'flow-evicted-001',
          started_at: '2026-01-01T00:00:01.000Z',
          finished_at: '2026-01-01T00:00:02.000Z',
        }
      );
    }, repo);

    try {
      // Running job refusal & missing job lookup
      const delRunning = deleteBoardJob(repo, hangId);
      assert.equal(delRunning.ok, false);
      assert.equal(delRunning.status, 'running');
      assert.equal(deleteBoardJob(repo, 'does-not-exist').status, null);

      // Standalone finished job deletion removes record and artifacts
      const delLegacy = deleteBoardJob(repo, 'codex-legacy-001');
      assert.equal(delLegacy.ok, true);
      assert.deepEqual(delLegacy.deleted_ids, ['codex-legacy-001']);
      assert.equal(fs.existsSync(legacyResult), false);

      // Flow deletion cascades to child jobs and unlinks spec/trace/child artifacts
      const delFlow = deleteBoardJob(repo, 'flow-del-001');
      assert.equal(delFlow.ok, true);
      assert.deepEqual(delFlow.deleted_ids.sort(), ['flow-child-001', 'flow-del-001']);
      assert.equal(fs.existsSync(flowSpec), false);
      assert.equal(fs.existsSync(flowTrace), false);
      assert.equal(fs.existsSync(childResult), false);

      // Placeholder flow deletion removes orphan children
      const delPlaceholder = deleteBoardJob(repo, 'flow-evicted-001');
      assert.equal(delPlaceholder.ok, true);
      assert.deepEqual(delPlaceholder.deleted_ids, ['orphan-child-001']);
    } finally {
      await cancelBoardJob(repo, hangId);
    }
  });
});

test('dsh client bundle has zero drift, exposes ./client, and runs /cospan-ctl', async () => {
  await withTempWorkspace(async ({ repo, home }) => {
    // 1. Verify zero drift between web/* + dsh/client-bridge.js and dsh/client.js
    const syncCheck = syncDshClient({ write: false });
    const diskClient = fs.readFileSync(path.join(ROOT_DIR, 'dsh', 'client.js'), 'utf8');
    assert.equal(diskClient, buildDshClientBundle());
    assert.equal(syncCheck.changed, false);
    assert.doesNotMatch(diskClient, /^\s*(?:import|export)\s/m);
    assert.match(diskClient, /\/cospan-flow/);
    assert.match(diskClient, /cospan flow trace/);
    assert.match(diskClient, /const CospanFlowView = /);
    assert.match(diskClient, /FV\.buildFlowModel\(/);

    // 2. Verify dsh/package.json manifest
    const dshPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'dsh', 'package.json'), 'utf8'));
    assert.equal(dshPkg.exports['./client'], './client.js');
    assert.equal(dshPkg.dsh.client.platform, 'web');
    assert.deepEqual(dshPkg.dsh.client.inject, [
      '@deepseek-ai/dsh-client-ui-sidebar-right',
      '@deepseek-ai/dsh-client-ui-session',
      '@deepseek-ai/dsh-client-ui-conversation',
      '@deepseek-ai/dsh-api-remotes',
    ]);

    // 3. Verify client.js UMD registration via simulated __ModuleLoader__
    const loadedModule = loadDshClientModule(diskClient);
    const tabRegs = [];
    const slotRegs = [];
    loadedModule.apply({
      effect: (fn) => fn(),
      sidebarRightTabs: { register: (cfg) => tabRegs.push(cfg) },
      slots: {
        inject: (_slot, cb) => cb(),
        register: (meta) => slotRegs.push(meta.name),
      },
      sidebarRight: {},
      remote: { commands: {} },
    });
    assert.equal(tabRegs[0].id, 'cospan-dsh');
    assert.equal(tabRegs[0].kind, 'cospan');
    assert.deepEqual(slotRegs, [
      'sidebar.right.pane.tab',
      'sidebar.right.pane.tab.title',
      'conversation.session.header.actions',
    ]);

    // 4. Verify dsh/index.mjs registers /cospan-ctl and handles list / detail / cancel
    const registeredCommands = [];
    const registeredTools = [];
    applyDshPlugin({
      inject(deps, fn) {
        if (deps[0] === 'tools') {
          fn({ get: () => null, tools: { register: (t) => registeredTools.push(t) } });
        } else if (deps[0] === 'commands') {
          fn({ get: () => null, commands: { register: (c) => registeredCommands.push(c) } });
        }
      },
    });
    const ctl = registeredCommands.find((c) => c.name === 'cospan-ctl');
    const sendTool = registeredTools.find((t) => t.name === 'cospan_send');
    assert.ok(ctl && sendTool, 'expected /cospan-ctl and cospan_send registrations');

    const fakeAgent = { session: { id: 'dsh-s42', header: { id: 'dsh-s42', cwd: repo } } };
    const savedEnv = {
      CODEX_BIN: process.env.CODEX_BIN,
      COSPAN_CONFIG_DIR: process.env.COSPAN_CONFIG_DIR,
      FAKE_CODEX_HANG: process.env.FAKE_CODEX_HANG,
    };
    process.env.CODEX_BIN = FAKE_CODEX;
    process.env.COSPAN_CONFIG_DIR = home;
    process.env.FAKE_CODEX_HANG = '1';
    let dshSend;
    try {
      dshSend = await sendTool.execute({ to: 'codex', prompt: 'DSH task' }, { agent: fakeAgent });
    } finally {
      for (const [key, val] of Object.entries(savedEnv)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    }
    assert.equal(dshSend.ok, true, dshSend.output);
    const hangId = JSON.parse(dshSend.output).job_id;

    const listRes = await ctl.handler({ agent: fakeAgent, rawInput: '{"action":"list"}' });
    assert.equal(listRes.kind, 'success');
    const listBody = JSON.parse(listRes.text);
    assert.equal(listBody.jobs[0].id, hangId);
    assert.equal(listBody.jobs[0].caller_host, 'dsh');
    assert.equal(listBody.jobs[0].caller_session_id, 'dsh-s42');
    assert.equal(listBody.jobs[0].caller_match, true);

    const detailRes = await ctl.handler({
      agent: fakeAgent,
      rawInput: JSON.stringify({ action: 'detail', id: hangId }),
    });
    assert.equal(detailRes.kind, 'success');
    assert.equal(JSON.parse(detailRes.text).job_id, hangId);

    const cancelRes = await ctl.handler({
      agent: fakeAgent,
      rawInput: JSON.stringify({ action: 'cancel', id: hangId }),
    });
    assert.equal(cancelRes.kind, 'success');
    assert.equal(JSON.parse(cancelRes.text).status, 'canceled');

    const delRes = await ctl.handler({
      agent: fakeAgent,
      rawInput: JSON.stringify({ action: 'delete', id: hangId }),
    });
    assert.equal(delRes.kind, 'success');
    assert.equal(JSON.parse(delRes.text).ok, true);
  });
});

test('legacy sidecar launcher exports the server and serves browser assets', async () => {
  const legacy = await import('../../src/sidecar/server.mjs');
  assert.equal(legacy.startSidecarServer, startSidecarServer);
  const child = spawn(process.execPath, ['src/sidecar/server.mjs', '--port', '0'], {
    cwd: ROOT_DIR,
    env: { ...process.env, ANTIGRAVITY_SIDECAR_UI_TOKEN: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
    timeout: 10000,
  });
  const closed = once(child, 'close');
  try {
    const lines = createInterface({ input: child.stdout });
    const { value } = await lines[Symbol.asyncIterator]().next();
    assert.match(value, /^\[sidecar\] listening on 127\.0\.0\.1:\d+$/);
    const addr = value.split(' ').at(-1);
    const response = await fetch(`http://${addr}/board.css`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/css/);
  } finally {
    child.kill();
    await closed;
  }
});

test('Antigravity sidecar enforces token auth and emits sidecar.json', async () => {
  await withTempWorkspace(async ({ repo, home }) => {
    const sidecar = await startSidecarServer({
      port: 0,
      token: 'test-tok',
      workspaceFallback: repo,
      quiet: true,
    });

    try {
      // 1. Static assets & HTML shell
      const htmlRes = await fetch(`${sidecar.url}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /\/board\.css/);
      assert.match(html, /\/flow-view\.js/);
      assert.match(html, /\/board\.js/);
      assert.match(html, /\/sidecar-bridge\.js/);

      const flowViewRes = await fetch(`${sidecar.url}/flow-view.js`);
      assert.equal(flowViewRes.status, 200);
      assert.match(await flowViewRes.text(), /CospanFlowView/);

      const jsRes = await fetch(`${sidecar.url}/board.js`);
      assert.equal(jsRes.status, 200);
      assert.match(await jsRes.text(), /CospanBoard/);

      // 2. Launch a hanging job and query /api/board + /api/job + /api/cancel
      const hang = runCospanInHome(['send', '--to', 'codex', '--json', '--prompt', 'Sidecar job'], {
        cwd: repo,
        home,
        env: { FAKE_CODEX_HANG: '1', ANTIGRAVITY_CONVERSATION_ID: 'agy-conv-9' },
      });
      const hangId = JSON.parse(hang.stdout).job_id;

      const getAuth = (p) =>
        fetch(`${sidecar.url}${p}`, { headers: { 'X-Sidecar-Token': 'test-tok' } });
      const wsParam = encodeURIComponent(pathToFileURL(repo).href);
      const boardRes = await getAuth(`/api/board?workspace=${wsParam}&conversationId=agy-conv-9`);
      assert.equal(boardRes.status, 200);
      const boardJson = await boardRes.json();
      assert.equal(boardJson.jobs[0].id, hangId);
      assert.equal(boardJson.jobs[0].caller_match, true);

      const jobRes = await getAuth(`/api/job?id=${encodeURIComponent(hangId)}`);
      assert.equal(jobRes.status, 200);
      assert.equal((await jobRes.json()).job_id, hangId);

      // Unauthorized POST /api/cancel & /api/delete without token -> 401
      const postJson = (p, body, tok = null) =>
        fetch(`${sidecar.url}${p}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(tok ? { 'X-Sidecar-Token': tok } : {}),
          },
          body: JSON.stringify(body),
        });
      assert.equal((await postJson('/api/cancel', { workspace: repo, id: hangId })).status, 401);
      assert.equal((await postJson('/api/delete', { workspace: repo, id: hangId })).status, 401);

      // Deleting a running job returns 409; cancel then delete returns 200 and removes it
      assert.equal(
        (await postJson('/api/delete', { workspace: repo, id: hangId }, 'test-tok')).status,
        409
      );
      const authCancel = await postJson('/api/cancel', { workspace: repo, id: hangId }, 'test-tok');
      assert.equal(authCancel.status, 200);
      assert.equal((await authCancel.json()).status, 'canceled');

      const authDelete = await postJson('/api/delete', { workspace: repo, id: hangId }, 'test-tok');
      assert.equal(authDelete.status, 200);
      assert.equal((await authDelete.json()).ok, true);
      const afterBoard = await (await getAuth(`/api/board?workspace=${wsParam}`)).json();
      assert.equal(
        afterBoard.jobs.some((j) => j.id === hangId),
        false
      );

      // 3. Verify installForAgyHost sidecar.json & plugin.json schema compliance
      const agyPluginsRoot = path.join(home, 'agy-plugins');
      const agyInstall = installForAgyHost({
        discovered: { agy: { installed: true } },
        pluginsRoot: agyPluginsRoot,
      });
      const sidecarJsonPath = path.join(
        agyInstall.pluginDir,
        'sidecars',
        'cospan_board',
        'sidecar.json'
      );
      assert.equal(fs.existsSync(sidecarJsonPath), true);
      const sidecarManifest = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8'));
      assert.equal(sidecarManifest.command, process.execPath);
      assert.ok(
        sidecarManifest.args[0].endsWith(path.join('src', 'hosts', 'sidebar', 'sidecar-server.mjs'))
      );
      assert.equal(sidecarManifest.has_web_ui, true);
      assert.equal(sidecarManifest.restart_policy, 'always');
      assert.equal(sidecarManifest.agent_permissions.allows_user_interactions, false);
      const entrypoints = sidecarManifest.ui_config.views.map((v) => v.entrypoint);
      assert.deepEqual(entrypoints, [
        'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
        'SIDECAR_UI_ENTRYPOINT_SIDEBAR',
      ]);

      const pluginJson = JSON.parse(
        fs.readFileSync(path.join(agyInstall.pluginDir, 'plugin.json'), 'utf8')
      );
      const allowedKeys = new Set([
        'name',
        'description',
        'logo',
        'suggestedPrompts',
        'displayName',
        'version',
        'author',
        'homepage',
        'repository',
        'disabled',
      ]);
      for (const key of Object.keys(pluginJson)) {
        assert.ok(allowedKeys.has(key), `unexpected plugin.json key: ${key}`);
      }
    } finally {
      await sidecar.close();
    }
  });
});

test('global repos fold worktrees, pin empty roots, and hide extinct orphans', async () => {
  await withTempWorkspace(async ({ repo, home }) => {
    const main = fs.realpathSync.native(repo);
    const common = path.join(main, '.git');
    const fixture = fs.realpathSync.native(home);
    const empty = path.join(fixture, 'fresh');
    const worktree = path.join(fixture, 'branch');
    const deleted = path.join(fixture, 'deleted-branch');
    const scratch = path.join(fixture, 'deleted-scratch');
    const live = path.join(fixture, 'deleted-live');
    const wtGit = path.join(common, 'worktrees', 'branch');
    for (const dir of [empty, worktree, wtGit]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(worktree, '.git'), 'gitdir: ' + wtGit);
    fs.writeFileSync(path.join(wtGit, 'commondir'), '../..');
    const index = path.join(home, 'repo-index');
    fs.mkdirSync(index);
    fs.writeFileSync(
      path.join(index, 'family.json'),
      JSON.stringify({
        common_git_dir: common,
        trajectories: [
          { workspace_root: deleted, trajectory_dir: workspaceTrajectoryDir(deleted) },
        ],
      })
    );
    seedTrajectory(deleted, [{ id: 'historical', status: 'done', caller_session_id: 's' }]);
    seedTrajectory(scratch, [
      { id: 'orphan', status: 'done', cwd: scratch, caller_session_id: 'scratch-session' },
    ]);
    seedTrajectory(live, [{ id: 'live', status: 'running', cwd: live, pid: process.pid }]);
    for (const [index, parent] of ['first', 'second'].entries()) {
      const root = path.join(fixture, parent, 'shared');
      fs.mkdirSync(root, { recursive: true });
      seedTrajectory(root, [
        { id: parent, status: 'done', cwd: root, started_at: `2026-01-0${index + 1}` },
      ]);
    }
    const roots = [pathToFileURL(worktree).href, empty, main];
    const result = listGlobalRepos(roots, { callerSessionId: 's' });
    assert.deepEqual(
      result.repos.map((r) => [r.label, r.pinned, r.total, r.running]),
      [
        [path.basename(main), true, 1, 0],
        ['fresh', true, 0, 0],
        ['deleted-live', false, 1, 1],
        [path.join('second', 'shared'), false, 1, 0],
        [path.join('first', 'shared'), false, 1, 0],
      ]
    );
    assert.equal(result.session_count, 1);
    assert.equal(listGlobalRepos(roots, { callerSessionId: 'scratch-session' }).session_count, 1);
    const scratchBoard = listWorkspaceBoard(roots, {
      scope: 'session',
      callerSessionId: 'scratch-session',
    });
    assert.deepEqual(
      scratchBoard.jobs.map((j) => j.id),
      ['orphan']
    );
    assert.deepEqual(
      listWorkspaceBoard(roots, { repo: main, limit: 1 }).jobs.map((j) => j.id),
      ['historical']
    );
  });
});

test('board caches headers and hydrates only selected flows and sessions', async (t) => {
  await withTempWorkspace(async ({ repo, home }) => {
    const remote = fs.realpathSync.native(home);
    const caller = 'global-session';
    const job = (id, day, fields = {}) => ({
      id,
      target: 'agy',
      status: 'done',
      cwd: remote,
      caller_session_id: 'other-session',
      started_at: `2026-01-${day}`,
      finished_at: `2026-01-${day}`,
      spec_file: path.join(home, id + '.spec.json'),
      progress_file: path.join(home, id + '.progress.json'),
      ...fields,
    });
    const jobs = [
      job('old', '01'),
      job('mid', '03'),
      job('parent', '12', { target: 'flow', result_file: path.join(home, 'late.result') }),
      job('child', '02', { target: 'kiro', flow_id: 'parent', caller_session_id: caller }),
      job('sibling', '01', { flow_id: 'parent' }),
      job('live', '01', { status: 'running', pid: process.pid }),
    ];
    const state = seedTrajectory(remote, jobs);
    seedTrajectory(repo, [job('local', '01', { cwd: repo, caller_session_id: caller })]);
    for (const j of jobs) fs.writeFileSync(j.spec_file, '{"prompt":"sample"}');
    const reads = [];
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (file, ...args) => {
      reads.push(String(file));
      return read(file, ...args);
    });
    const first = listGlobalRepos(repo, { callerSessionId: caller });
    assert.equal(first.session_count, 2);
    assert.ok(reads.includes(state));
    assert.ok(!reads.some((f) => /\.(spec|progress|status)\.json$/u.test(f)));
    reads.length = 0;
    assert.deepEqual(listGlobalRepos(repo, { callerSessionId: caller }), first);
    assert.equal(reads.includes(state), false);
    const options = { repo: remote, limit: 1 };
    const page = listWorkspaceBoard(repo, options);
    assert.deepEqual(page.jobs.map((j) => j.id).sort(), ['child', 'live', 'parent', 'sibling']);
    assert.equal(page.jobs.find((j) => j.id === 'child').shared_skill, true);
    assert.equal(page.remaining, 2);
    assert.ok(reads.includes(jobs[2].spec_file));
    assert.ok(!reads.includes(jobs[0].spec_file) && !reads.includes(jobs[1].spec_file));
    reads.length = 0;
    listWorkspaceBoard(repo, options);
    assert.ok(!reads.includes(jobs[2].progress_file));
    assert.ok(reads.includes(jobs[5].progress_file));
    assert.equal(page.jobs.find((j) => j.id === 'parent').has_result, false);
    fs.writeFileSync(jobs[2].result_file, 'finished');
    assert.equal(
      listWorkspaceBoard(repo, options).jobs.find((j) => j.id === 'parent').has_result,
      true
    );
    const session = listWorkspaceBoard(repo, { callerSessionId: caller, scope: 'session' });
    assert.deepEqual(session.jobs.map((j) => j.id).sort(), ['child', 'local', 'parent', 'sibling']);
    assert.ok(session.jobs.find((j) => j.id === 'parent').caller_match);
    assert.ok(!reads.includes(jobs[0].spec_file) && !reads.includes(jobs[1].spec_file));
    assert.deepEqual(
      listWorkspaceBoard(repo, { ...options, offset: 1 }).jobs.map((j) => j.id),
      ['live', 'mid']
    );
    seedTrajectory(remote, [...jobs, job('new', '15')]);
    assert.equal(listGlobalRepos(repo).repos.find((r) => r.workspace_root === remote).total, 5);
    assert.deepEqual(
      listWorkspaceBoard(repo, options).jobs.map((j) => j.id),
      ['live', 'new']
    );
    const roots = [repo, remote, remote];
    assert.equal(listWorkspaceBoard(roots).jobs.length, 8);
    assert.equal(readBoardJobDetail(roots, 'parent').result_text, 'finished');
    assert.equal((await cancelBoardJob(roots, 'mid')).status, 'done');
    assert.deepEqual(deleteBoardJob(roots, 'mid').deleted_ids, ['mid']);
  });
});
