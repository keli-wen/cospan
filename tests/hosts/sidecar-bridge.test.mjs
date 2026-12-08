import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startSidecarServer } from '../../src/hosts/sidebar/sidecar-server.mjs';
import { cancelBoardJob, listWorkspaceBoard } from '../../src/hosts/sidebar/state.mjs';
import { ROOT_DIR } from '../helpers/paths.mjs';
import { runCospanInHome, withTempWorkspaces } from '../helpers/sidebar.mjs';

function mountSidecarBridge(sidecar, query) {
  const bridge = fs.readFileSync(path.join(ROOT_DIR, 'web', 'sidecar-bridge.js'), 'utf8');
  let onMessage;
  let adapter;
  const requests = [];
  const window = {
    location: { search: query.toString() },
    addEventListener(name, listener) {
      if (name === 'message') onMessage = listener;
    },
    CospanBoard: { mount: (_node, mounted) => (adapter = mounted) },
  };
  const document = { body: { style: {} }, getElementById: () => ({}) };
  const sidecarFetch = async (route, options) => {
    const url = new URL(route, sidecar.url);
    const res = await fetch(url, options);
    requests.push({ url, status: res.status });
    return res;
  };
  new Function('window', 'document', 'fetch', bridge)(window, document, sidecarFetch);
  const change = (payload) => onMessage({ data: { type: 'workspace-change', payload } });
  return { adapter, change, requests };
}

async function assertRejectedSidecarMutations(url, id, repo, workspace) {
  for (const action of ['cancel', 'delete']) {
    for (const headers of [{}, { 'X-Sidecar-Token': 'wrong' }]) {
      const res = await fetch(`${url}/api/${action}?token=host-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ workspace, id, repo }),
      });
      assert.equal(res.status, 401);
    }
  }
}

test('Antigravity bridge forwards all roots and protects targeted cross-repo actions', async () => {
  await withTempWorkspaces(3, async ({ repos: [main, second, other], home }) => {
    const sessionId = 'roaming';
    const res = runCospanInHome(['send', '--to', 'codex', '--json', '--prompt', 'Foreign job'], {
      cwd: other,
      home,
      env: { FAKE_CODEX_HANG: '1', ANTIGRAVITY_CONVERSATION_ID: sessionId },
    });
    assert.equal(res.code, 0, res.stderr);
    const { job_id: id } = JSON.parse(res.stdout);
    const sidecar = await startSidecarServer({
      token: 'host-token',
      quiet: true,
      workspaceFallback: main,
    });
    const roots = [main, second].map((dir) => pathToFileURL(dir).href);
    const query = new URLSearchParams({ token: 'host-token', conversationId: sessionId });
    for (const uri of roots) query.append('workspace', uri);
    try {
      const { adapter, change, requests } = mountSidecarBridge(sidecar, query);
      const index = await adapter.fetchRepos();
      assert.deepEqual(requests.at(-1).url.searchParams.getAll('workspace'), roots);
      assert.deepEqual(
        index.repos
          .filter((r) => r.pinned)
          .map((r) => r.label)
          .sort(),
        [path.basename(main), path.basename(second)].sort()
      );
      assert.equal(index.session_count, 1);
      assert.deepEqual((await adapter.fetchBoard()).jobs, []);
      const session = await adapter.fetchBoard({ scope: 'session' });
      assert.deepEqual(requests.at(-1).url.searchParams.getAll('workspace'), roots);
      assert.deepEqual(
        session.jobs.map((j) => [j.id, j.caller_match]),
        [[id, true]]
      );
      const repo = session.jobs[0].workspace_root;
      const page = await adapter.fetchBoard({ scope: 'all', repo, limit: 8, focusId: id });
      assert.equal(page.remaining, 0);
      assert.equal(requests.at(-1).url.searchParams.get('focusId'), id);
      assert.equal((await adapter.fetchDetail(id, repo)).prompt, 'Foreign job');
      await assert.rejects(adapter.fetchDetail(id), /not found/i);

      let notified;
      adapter.subscribe((next) => (notified = next));
      const nextRoots = [roots[0], pathToFileURL(other).href];
      change({ workspaceUris: nextRoots });
      assert.deepEqual(notified.workspaceUris, nextRoots);
      assert.equal(notified.sessionId, sessionId);
      assert.equal((await adapter.fetchDetail(id)).job.id, id);
      assert.deepEqual(requests.at(-1).url.searchParams.getAll('workspace'), nextRoots);
      await assert.rejects(adapter.deleteJob(id), /cannot delete running job/i);
      assert.equal(requests.at(-1).status, 409);
      change({ workspaceUris: roots });
      change({ conversationId: 'new-session' });
      assert.deepEqual(notified.workspaceUris, roots);
      assert.equal((await adapter.fetchRepos()).session_count, 0);

      for (const unknown of [home, path.join(other, 'unregistered')]) {
        await assert.rejects(adapter.fetchBoard({ scope: 'all', repo: unknown }), /unknown repo/i);
        assert.equal(requests.at(-1).status, 404);
      }
      for (const action of ['fetchDetail', 'cancelJob', 'deleteJob']) {
        await assert.rejects(adapter[action](id, home), /not found/i);
      }
      await assertRejectedSidecarMutations(sidecar.url, id, repo, roots);
      assert.equal(listWorkspaceBoard(other).jobs[0].status, 'running');
      const stopped = await adapter.cancelJob(id, repo);
      assert.equal(stopped.status, 'canceled');
      const deleted = await adapter.deleteJob(id, repo);
      assert.deepEqual(deleted.deleted_ids, [id]);
      assert.deepEqual(listWorkspaceBoard(other).jobs, []);
    } finally {
      await sidecar.close();
      await cancelBoardJob(other, id);
    }
  });
});

test('Antigravity rejects mutations and API reads without a valid token', async () => {
  const noTok = await startSidecarServer({ token: '', quiet: true });
  try {
    const res = await fetch(`${noTok.url}/api/delete`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'unconfigured' },
    });
    assert.equal(res.status, 401);
    assert.equal((await fetch(`${noTok.url}/api/repos`)).status, 401);
  } finally {
    await noTok.close();
  }
  const guarded = await startSidecarServer({ token: 'secret-tok', quiet: true });
  try {
    assert.equal((await fetch(`${guarded.url}/`)).status, 200);
    assert.equal((await fetch(`${guarded.url}/api/repos`)).status, 401);
    assert.equal((await fetch(`${guarded.url}/api/board`)).status, 401);
    assert.equal((await fetch(`${guarded.url}/api/job?id=missing`)).status, 401);
    assert.equal(
      (await fetch(`${guarded.url}/api/repos`, { headers: { 'X-Sidecar-Token': 'secret-tok' } }))
        .status,
      200
    );
  } finally {
    await guarded.close();
  }
});

test('Relative workspace routes inherit the launch session until the host clears it', async () => {
  await withTempWorkspaces(1, async ({ repos: [repo], home }) => {
    const launchSession = 'previous-conversation';
    const sent = runCospanInHome(['send', '--to', 'codex', '--json', '--prompt', 'Legacy job'], {
      cwd: repo,
      home,
      env: { FAKE_CODEX_HANG: '1', ANTIGRAVITY_CONVERSATION_ID: launchSession },
    });
    assert.equal(sent.code, 0, sent.stderr);
    const { job_id: id } = JSON.parse(sent.stdout);
    const previousSession = process.env.ANTIGRAVITY_CONVERSATION_ID;
    const previousCwd = process.cwd();
    const relative = path.basename(repo);
    const query = new URLSearchParams({ workspace: relative, token: 'host-token' });
    let sidecar;
    try {
      process.chdir(path.dirname(repo));
      process.env.ANTIGRAVITY_CONVERSATION_ID = launchSession;
      sidecar = await startSidecarServer({ token: 'host-token', quiet: true });
      const { adapter, change } = mountSidecarBridge(sidecar, query);
      const index = await adapter.fetchRepos();
      assert.equal(index.repos.find((r) => r.pinned)?.label, relative);
      assert.equal(index.session_count, 1);
      const legacy = await adapter.fetchBoard({ scope: 'session' });
      assert.equal(legacy.caller_session_id, launchSession);
      assert.equal(legacy.jobs[0].id, id);

      change({ conversationId: null });
      assert.equal((await adapter.fetchRepos()).session_count, 0);
      const cleared = await adapter.fetchBoard({ scope: 'session' });
      assert.equal(cleared.caller_session_id, null);
      assert.deepEqual(cleared.jobs, []);
      const local = await adapter.fetchBoard();
      assert.deepEqual(
        local.jobs.map((j) => j.id),
        [id]
      );
      assert.equal((await adapter.fetchDetail(id)).job.id, id);

      // Only workspace accepts a relative path. Explicit targets must match the allowlist.
      await assert.rejects(adapter.fetchBoard({ scope: 'all', repo: relative }), /unknown repo/i);
      await assert.rejects(adapter.fetchDetail(id, relative), /not found/i);
      await assert.rejects(adapter.cancelJob(id, relative), /not found/i);
      await assert.rejects(adapter.deleteJob(id, relative), /not found/i);
      const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'host-token' };
      const canceled = await fetch(`${sidecar.url}/api/cancel`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspace: relative, id }),
      });
      assert.equal(canceled.status, 200);
      assert.equal((await canceled.json()).status, 'canceled');
      const deleteQuery = new URLSearchParams({ workspace: relative, id });
      const deleted = await fetch(`${sidecar.url}/api/delete?${deleteQuery}`, {
        method: 'POST',
        headers,
      });
      assert.equal(deleted.status, 200);
      assert.deepEqual((await deleted.json()).deleted_ids, [id]);
    } finally {
      process.chdir(previousCwd);
      if (previousSession === undefined) delete process.env.ANTIGRAVITY_CONVERSATION_ID;
      else process.env.ANTIGRAVITY_CONVERSATION_ID = previousSession;
      await sidecar?.close();
      await cancelBoardJob(repo, id);
    }
  });
});
