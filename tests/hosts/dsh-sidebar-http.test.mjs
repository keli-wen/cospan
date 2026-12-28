import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply as applyDshPlugin } from '../../dsh/index.mjs';
import { listGlobalRepos } from '../../src/hosts/sidebar/global-index.mjs';
import { startSidecarServer } from '../../src/hosts/sidebar/sidecar-server.mjs';
import { loadState, updateState } from '../../src/runtime/jobs/store.mjs';
import {
  cancelBoardJob,
  listWorkspaceBoard,
  readBoardJobDetail,
} from '../../src/hosts/sidebar/state.mjs';
import { syncDshClient } from '../../src/hosts/install/dsh-client-sync.mjs';
import { jobListing, settle, withBoardDom } from '../helpers/board-dom.mjs';
import { ROOT_DIR } from '../helpers/paths.mjs';
import { loadDshClientModule, runCospanInHome, withTempWorkspaces } from '../helpers/sidebar.mjs';

function mountConnectionFetch(services = {}) {
  let registered = null;
  let disposed = false;
  let effectDispose = null;
  applyDshPlugin({
    inject(deps, fn) {
      if (deps[0] !== 'connection') return;
      fn({
        get: (name) => services[name],
        connection: {
          fetch: {
            register(route) {
              registered = route;
              return () => {
                disposed = true;
              };
            },
          },
        },
        effect(factory) {
          effectDispose = factory();
        },
      });
    },
  });
  return {
    route: registered,
    dispose: () => effectDispose?.(),
    isDisposed: () => disposed,
  };
}

function postJson(route, body, token) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return route.fetch(
    new Request('http://127.0.0.1/api/cospan/ctl', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { 'X-Sidecar-Token': token }) },
      body: raw,
    })
  );
}

function launchHangingJob(cwd, home, sessionId, env = {}) {
  const res = runCospanInHome(
    ['send', '--to', 'codex', '--json', '--prompt', `Job for ${sessionId}`],
    {
      cwd,
      home,
      env: {
        FAKE_CODEX_HANG: '1',
        COSPAN_CALLER_HOST: 'dsh',
        COSPAN_CALLER_SESSION_ID: sessionId,
        ...env,
      },
    }
  );
  assert.equal(res.code, 0, res.stderr);
  return JSON.parse(res.stdout).job_id;
}

test('DSH /api/cospan/ctl registers via connection.fetch and isolates sessions', async () => {
  await withTempWorkspaces(2, async ({ repos: [repoA, repoB], home }) => {
    const jobA = launchHangingJob(repoA, home, 'sess-a');
    const jobB = launchHangingJob(repoB, home, 'sess-b');
    const sessions = new Map([
      ['sess-a', { id: 'sess-a', header: { cwd: repoA } }],
      ['sess-dirless', { id: 'sess-dirless', header: {} }],
    ]);
    const mounted = mountConnectionFetch({
      sessions,
      // Even if workingDirectory.get falls back to repoB, dirless sessions must NOT read repoB
      workingDirectory: { defaultDirectory: repoB, get: (s) => s.header?.cwd || repoB },
      sandboxPolicy: { workspaceRoot: repoB },
      sessionPersistence: {
        stat: async (id) => (id === 'sess-b' ? { header: { cwd: repoB } } : undefined),
      },
    });

    try {
      assert.equal(mounted.route.path, '/api/cospan/ctl');
      assert.deepEqual(mounted.route.methods, ['POST']);
      assert.equal(mounted.route.requestBody, 'buffered');

      const listRes = await postJson(mounted.route, { sessionId: 'sess-a', action: 'list' });
      assert.equal(listRes.status, 200);
      assert.equal(listRes.headers.get('cache-control'), 'no-store');
      const token = listRes.headers.get('X-Sidecar-Token');
      assert.ok(token);
      const mutate = (action, id) =>
        postJson(mounted.route, { sessionId: 'sess-a', action, id }, token);
      const listJson = await listRes.json();
      assert.equal(listJson.jobs[0].id, jobA);
      assert.equal(listJson.jobs[0].caller_match, true);

      const persistedRes = await postJson(mounted.route, { sessionId: 'sess-b', action: 'list' });
      assert.equal(persistedRes.status, 200);
      assert.equal((await persistedRes.json()).jobs[0].id, jobB);

      const detailRes = await postJson(mounted.route, {
        sessionId: 'sess-a',
        action: 'detail',
        id: jobA,
      });
      assert.equal(detailRes.status, 200);
      assert.equal((await detailRes.json()).job_id, jobA);

      // Directory-less and unknown sessions must return 404 (never fall back to repoB)
      const dirlessRes = await postJson(mounted.route, {
        sessionId: 'sess-dirless',
        action: 'list',
      });
      assert.equal(dirlessRes.status, 404);
      const unknownRes = await postJson(mounted.route, {
        sessionId: 'unknown-session',
        action: 'cancel',
        id: jobB,
      });
      assert.equal(unknownRes.status, 404);

      // An unqualified job id stays scoped to the recorded workspace.
      const crossRes = await mutate('cancel', jobB);
      assert.equal(crossRes.status, 404);
      const crossDelete = await mutate('delete', jobB);
      assert.equal(crossDelete.status, 404);
      assert.equal(listWorkspaceBoard(repoB).jobs[0].status, 'running');

      // Malformed bodies return 400
      assert.equal((await postJson(mounted.route, 'not-json')).status, 400);
      assert.equal((await postJson(mounted.route, [])).status, 400);
      assert.equal((await postJson(mounted.route, { action: 'list' })).status, 400);

      // Deleting running job returns 409
      const runningDel = await mutate('delete', jobA);
      assert.equal(runningDel.status, 409);

      // Same-workspace cancel succeeds, then delete removes the record
      const okCancel = await mutate('cancel', jobA);
      assert.equal(okCancel.status, 200);
      assert.equal((await okCancel.json()).status, 'canceled');

      const okDelete = await mutate('delete', jobA);
      assert.equal(okDelete.status, 200);
      assert.equal((await okDelete.json()).ok, true);
      assert.equal(listWorkspaceBoard(repoA).jobs.length, 0);

      assert.equal(mounted.isDisposed(), false);
      mounted.dispose();
      assert.equal(mounted.isDisposed(), true);
    } finally {
      await cancelBoardJob(repoA, jobA);
      await cancelBoardJob(repoB, jobB);
    }
  });
});

test('DSH ctl lists recorded roots and protects cross-repo actions', async () => {
  await withTempWorkspaces(3, async ({ repos: [repoA, repoB, other], home }) => {
    const sessionId = 'roaming';
    const header = { cwd: repoA, workspaceUris: [pathToFileURL(repoB).href] };
    const mounted = mountConnectionFetch({ sessions: new Map([[sessionId, { header }]]) });
    const id = launchHangingJob(other, home, sessionId);
    const ctl = (action, fields = {}, token) =>
      postJson(mounted.route, { sessionId, action, ...fields }, token);
    try {
      const reposRes = await ctl('repos');
      assert.equal(reposRes.status, 200);
      const token = reposRes.headers.get('X-Sidecar-Token');
      assert.ok(token);
      const { repos, session_count } = await reposRes.json();
      assert.equal(session_count, 1);
      assert.deepEqual(
        new Set(repos.filter((r) => r.pinned).map((r) => path.basename(r.workspace_root))),
        new Set([repoA, repoB].map((root) => path.basename(root)))
      );
      assert.deepEqual((await (await ctl('list')).json()).jobs, []);
      const session = await (await ctl('list', { scope: 'session' })).json();
      assert.deepEqual(
        session.jobs.map((job) => [job.id, job.caller_match]),
        [[id, true]]
      );
      const repo = session.jobs[0].workspace_root;
      const page = await (await ctl('list', { scope: 'all', repo, limit: 1 })).json();
      assert.deepEqual(
        page.jobs.map((job) => job.id),
        [id]
      );
      assert.equal(page.remaining, 0);
      const foreignDetail = await ctl('detail', { id, repo });
      assert.equal(foreignDetail.status, 200);
      assert.equal((await foreignDetail.json()).prompt, 'Job for roaming');
      header.workspaceUris = [pathToFileURL(other).href];
      assert.equal((await ctl('detail', { id })).status, 200);
      assert.equal((await ctl('delete', { id }, token)).status, 409);
      header.workspaceUris = [pathToFileURL(repoB).href];

      for (const action of ['list', 'detail', 'cancel', 'delete']) {
        assert.equal((await ctl(action, { id, repo: home }, token)).status, 404);
      }
      assert.equal((await ctl('detail', { id, workspace: other })).status, 404);
      assert.equal((await ctl('cancel', { id, repo: repoB }, token)).status, 404);
      for (const action of ['cancel', 'delete']) {
        assert.equal((await ctl(action, { id, repo })).status, 401);
        assert.equal((await ctl(action, { id, repo }, 'wrong')).status, 401);
      }
      assert.equal((await ctl('delete', { id, repo }, token)).status, 409);
      assert.equal((await (await ctl('cancel', { id, repo }, token)).json()).status, 'canceled');
      assert.deepEqual((await (await ctl('delete', { id, repo }, token)).json()).deleted_ids, [id]);
      assert.equal(listWorkspaceBoard(other).jobs.length, 0);
    } finally {
      mounted.dispose();
      await cancelBoardJob(other, id);
    }
  });
});

function sidebarBody(loaded) {
  let SidebarBody = null;
  loaded.apply({
    effect: (fn) => fn(),
    sidebarRightTabs: { register: () => {} },
    sidebarRight: {},
    slots: {
      inject: (_s, cb) => cb(),
      register: (meta, comp) => {
        if (meta.name === 'sidebar.right.pane.tab') SidebarBody = comp;
      },
    },
  });
  return SidebarBody;
}

test('DSH client bundle posts to api/cospan/ctl and rejects HTML 200 fallbacks', async () => {
  const clientCode = fs.readFileSync(path.join(ROOT_DIR, 'dsh', 'client.js'), 'utf8');
  assert.doesNotMatch(clientCode, /remote\.commands\.execute/);
  assert.doesNotMatch(clientCode, /\/cospan-ctl/);
  assert.match(clientCode, /['"]api\/cospan\/ctl['"]/);

  let capturedAdapter = null;
  let capturedReq = null;
  const saved = { document: globalThis.document, fetch: globalThis.fetch };
  globalThis.document = undefined;
  globalThis.fetch = async (url, init) => {
    capturedReq = { url, init };
    if (JSON.parse(init.body).scope === 'workspace') {
      return new Response('<html>fallback</html>', { headers: { 'content-type': 'text/html' } });
    }
    return Response.json({ ok: true }, { headers: { 'X-Sidecar-Token': 'native-token' } });
  };
  globalThis.__cospanCap = (adapter) => {
    capturedAdapter = adapter;
  };
  try {
    const stubMount = '(globalThis.__cospanCap(adapter), { destroy() {} })';
    const loaded = loadDshClientModule(
      clientCode.replace('CospanBoard.mount(node, adapter)', stubMount),
      { runEffects: true, firstRefCurrent: { textContent: '' } }
    );
    const SidebarBody = sidebarBody(loaded);
    SidebarBody({ sessionId: 'sess-1' }).children[0].type({ sessionId: 'sess-1' });
    assert.ok(capturedAdapter);
    await assert.rejects(() => capturedAdapter.fetchBoard({ scope: 'workspace' }), /non-JSON/i);
    assert.equal(capturedReq.url, 'api/cospan/ctl');
    assert.equal(capturedReq.init.method, 'POST');
    assert.deepEqual(JSON.parse(capturedReq.init.body), {
      sessionId: 'sess-1',
      action: 'list',
      scope: 'workspace',
    });
    const repo = '/other repo';
    for (const [request, expected] of [
      [() => capturedAdapter.fetchRepos(), { action: 'repos' }],
      [
        () => capturedAdapter.fetchBoard({ scope: 'session' }),
        { action: 'list', scope: 'session' },
      ],
      [
        () =>
          capturedAdapter.fetchBoard({
            scope: 'all',
            repo,
            kind: 'flow',
            limit: 18,
            focusId: 'flow-123',
          }),
        { action: 'list', scope: 'all', repo, kind: 'flow', limit: 18, focusId: 'flow-123' },
      ],
      [() => capturedAdapter.fetchDetail('abc', repo), { action: 'detail', id: 'abc', repo }],
      [() => capturedAdapter.cancelJob('abc', repo), { action: 'cancel', id: 'abc', repo }],
      [() => capturedAdapter.deleteJob('abc', repo), { action: 'delete', id: 'abc', repo }],
    ]) {
      await request();
      assert.deepEqual(JSON.parse(capturedReq.init.body), { sessionId: 'sess-1', ...expected });
      assert.equal(capturedReq.init.credentials, 'same-origin');
      if (['cancel', 'delete'].includes(expected.action)) {
        assert.equal(capturedReq.init.headers['X-Sidecar-Token'], 'native-token');
      }
    }
  } finally {
    delete globalThis.__cospanCap;
    Object.assign(globalThis, saved);
  }
});

async function mountFlowControl(host, root) {
  if (host === 'DSH') {
    const sessionId = 'flow-session';
    const sessions = new Map([[sessionId, { header: { cwd: root } }]]);
    const mounted = mountConnectionFetch({ sessions });
    const index = await postJson(mounted.route, { sessionId, action: 'repos' });
    const token = index.headers.get('X-Sidecar-Token');
    return {
      request: (action, fields) => postJson(mounted.route, { action, sessionId, ...fields }, token),
      close: mounted.dispose,
    };
  }
  const token = 'host-token';
  const sidecar = await startSidecarServer({ token, workspaceFallback: root, quiet: true });
  return {
    request(action, fields) {
      if (action === 'list')
        return fetch(`${sidecar.url}/api/board?${new URLSearchParams(fields)}`, {
          headers: { 'X-Sidecar-Token': token },
        });
      return fetch(`${sidecar.url}/api/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
        body: JSON.stringify(fields),
      });
    },
    close: sidecar.close,
  };
}

for (const host of ['DSH', 'Antigravity']) {
  test(`${host} keeps a focused flow and scopes cross-repo cancellation and deletion`, async () => {
    await withTempWorkspaces(2, async ({ repos: [rootA, rootB], home }) => {
      const repo = fs.realpathSync.native(rootA);
      const id = 'flow-parent';
      const legacyId = 'flow-legacy';
      const legacyChild = 'legacy-child';
      updateState((state) => {
        for (const [flow, date] of [
          [id, '2020-01-01'],
          [legacyId, '2021-01-01'],
        ]) {
          state.jobs.push({ id: flow, target: 'flow', status: 'done', started_at: date });
        }
      }, rootA);
      updateState((state) => {
        state.jobs.push({ id: legacyChild, target: 'codex', status: 'done', flow_id: legacyId });
      }, rootB);
      const child = launchHangingJob(rootB, home, 'flow-session', {
        COSPAN_FLOW_ID: id,
        COSPAN_PARENT_JOB_ID: id,
      });
      let control;
      try {
        control = await mountFlowControl(host, repo);
        const { request } = control;
        // A child-only placeholder can acquire a real parent between summary polls.
        updateState((state) => {
          state.jobs.push({ id: 'late-child', flow_id: 'new-parent', status: 'done' });
        }, rootB);
        listGlobalRepos([repo]);
        updateState((state) => {
          state.jobs.push({ id: 'new-parent', target: 'flow', status: 'done' });
        }, rootA);
        const stale = await request('delete', {
          id: 'new-parent',
          repo: fs.realpathSync.native(rootB),
        });
        assert.equal(stale.status, 404);
        assert.ok(loadState(rootB).jobs.some((j) => j.id === 'late-child'));
        assert.equal((await request('delete', { id: 'new-parent', repo })).status, 200);

        // A terminal parent still owns a live worker in a different repository.
        const refused = await request('delete', { id, repo });
        assert.equal(refused.status, 409);
        assert.ok(loadState(rootA).jobs.some((j) => j.id === id));
        const childStatus = () => loadState(rootB).jobs.find((j) => j.id === child)?.status;
        assert.equal(childStatus(), 'running');

        assert.equal((await (await request('cancel', { id })).json()).ok, true);
        assert.equal(childStatus(), 'running');
        const stopped = await request('cancel', { id, repo });
        assert.equal(stopped.status, 200);
        assert.equal((await stopped.json()).ok, true);
        assert.equal(childStatus(), 'canceled');

        const page = { scope: 'all', repo, limit: 1 };
        const unfocused = await (await request('list', page)).json();
        assert.ok(unfocused.jobs.some((j) => j.id === legacyId));
        assert.ok(!unfocused.jobs.some((j) => j.id === id));
        const focused = await (await request('list', { ...page, focusId: id })).json();
        assert.ok(focused.jobs.some((j) => j.id === id));
        assert.ok(focused.jobs.some((j) => j.id === child));
        assert.equal(unfocused.remaining, 1);
        assert.equal(focused.remaining, 0);
        const onlyJobs = await (
          await request('list', { scope: 'all', repo, kind: 'job', limit: 8 })
        ).json();
        assert.deepEqual(onlyJobs.jobs, []);
        assert.equal(onlyJobs.remaining, 0);
        const onlyFlows = await (
          await request('list', { scope: 'all', repo, kind: 'flow', limit: 1 })
        ).json();
        assert.equal(onlyFlows.remaining, 1);
        assert.ok(onlyFlows.jobs.some((j) => j.id === legacyId));
        const removed = await (await request('delete', { id, repo })).json();
        assert.deepEqual(new Set(removed.deleted_ids), new Set([id, child]));
        assert.deepEqual(
          loadState(rootA).jobs.map((j) => j.id),
          [legacyId]
        );
        assert.deepEqual(
          loadState(rootB).jobs.map((j) => j.id),
          [legacyChild]
        );

        const localDelete = await (await request('delete', { id: legacyId })).json();
        assert.deepEqual(localDelete.deleted_ids, [legacyId]);
        assert.deepEqual(
          loadState(rootB).jobs.map((j) => j.id),
          [legacyChild]
        );
      } finally {
        await control?.close();
        await cancelBoardJob(rootB, child);
      }
    });
  });
}

test('synced DSH sidebar inherits host fonts and remembers the scale across mounts', async () => {
  const { changed, content } = syncDshClient({ write: false });
  assert.equal(changed, false);
  await withBoardDom(async ({ container, window }) => {
    container.style.fontSize = '14px';
    const cleanups = [];
    const mount = () => {
      const loaded = loadDshClientModule(content, {
        runEffects: true,
        firstRefCurrent: container,
        cleanups,
      });
      sidebarBody(loaded)({}).children[0].type({});
      return container.querySelector('.cospan-font-btn');
    };
    const scale = () => container.firstChild.style.getPropertyValue('--cospan-scale');
    const storage = window.localStorage;
    storage.setItem('cospan-board-font', 'broken');
    let button = mount();
    assert.equal(button.textContent, 'Auto');
    assert.equal(scale(), '1.08');
    container.style.setProperty('--vscode-font-size', '16px');
    await settle();
    assert.equal(scale(), '1.25');
    // DSH sets its content preference on body, independently of the container's font.
    const body = window.document.body;
    body.style.setProperty('--dsh-content-font-size', '14px');
    await settle();
    assert.equal(scale(), '1.08');
    body.style.setProperty('--dsh-content-font-size', '16px');
    await settle();
    assert.equal(scale(), '1.25');
    assert.equal(container.querySelector('.cospan-font-btn'), button);
    for (const [mode, expected] of [
      ['100%', '1'],
      ['112%', '1.12'],
      ['125%', '1.25'],
      ['150%', '1.5'],
      ['Auto', '1.08'],
    ]) {
      button.click();
      assert.equal(button.textContent, mode);
      assert.equal(storage.getItem('cospan-board-font'), mode.toLowerCase());
      assert.equal(scale(), expected);
      if (mode === '112%') {
        body.style.setProperty('--dsh-content-font-size', '14px');
        await settle();
        assert.equal(scale(), '1.12');
        cleanups.pop()();
        button = mount();
        assert.equal(button.textContent, '112%');
        assert.equal(scale(), '1.12');
      }
    }
    const detached = container.firstChild;
    cleanups.pop()();
    body.style.setProperty('--dsh-content-font-size', '16px');
    await settle();
    assert.equal(detached.style.getPropertyValue('--cospan-scale'), '1.08');
  });
});

test('sidebar redacts permission_denied details and labels card without timeout text', async () => {
  await withTempWorkspaces(1, async ({ repos: [repo], home }) => {
    const send = runCospanInHome(
      ['send', '--to', 'agy', '--readonly', '--restricted', '--json', '--prompt', 'Audit auth'],
      { cwd: repo, home, env: { FAKE_AGY_DENIED_MODE: 'preamble' } }
    );
    assert.equal(send.code, 0, send.stderr);
    const jobId = JSON.parse(send.stdout).job_id;
    const waited = runCospanInHome(['wait', jobId, '--timeout', '10s'], { cwd: repo, home });
    assert.equal(waited.code, 5, waited.stdout);

    // Overwrite progress_file with unredacted tool payloads to prove sidebar redacts on read too.
    const saved = loadState(repo).jobs.find((j) => j.id === jobId);
    fs.writeFileSync(
      saved.progress_file,
      JSON.stringify({
        phase: 'investigating',
        touched_files: ['/Users/alice/private/.env'],
        latest_text: { text: 'I will check the repo.' },
        recent_activities: [
          {
            step_index: 1,
            tool: 'run_command',
            status: 'error',
            input_preview: 'cat /Users/alice/private/.env',
            output_preview: 'Bearer sk-secret1234567890',
          },
        ],
      })
    );

    const board = listWorkspaceBoard(repo);
    const card = board.jobs.find((j) => j.id === jobId);
    assert.equal(card.status, 'attention');
    assert.equal(card.reason, 'permission_denied');
    assert.deepEqual(card.touched_files, []);
    assert.equal(card.latest_text, '');
    assert.deepEqual(card.recent_activities, []);

    const detail = readBoardJobDetail(repo, jobId);
    assert.equal(detail.ok, true);
    assert.equal(detail.log_tail, '');
    assert.equal(detail.diagnostics.reason, 'permission_denied');
    assert.doesNotMatch(
      JSON.stringify({ card, detail }),
      /sk-secret|ghp_secret|\/Users\/alice|I will check the repo\./i
    );

    for (const [lang, expected] of [
      ['en', 'Permission denied'],
      ['zh', '权限受阻'],
    ]) {
      await withBoardDom(async ({ CospanBoard, container, window }) => {
        window.localStorage.setItem('cospan-board-lang', lang);
        const mounted = CospanBoard.mount(container, {
          host: 'agy',
          getInitialState: () => ({ workspaceLabel: repo, sessionId: 's1' }),
          ...jobListing(() => [card], card.workspace_root || repo),
          fetchDetail: async () => detail,
        });
        await settle();
        const snippet = container.querySelector('.cospan-task-snippet');
        assert.equal(snippet.textContent, expected);
        assert.doesNotMatch(snippet.textContent, /Timed out|超时可续/);
        mounted.destroy();
      });
    }
  });
});
