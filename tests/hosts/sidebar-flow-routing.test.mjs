import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { listGlobalRepos, resolveSidebarJobRoot } from '../../src/hosts/sidebar/global-index.mjs';
import { startSidecarServer } from '../../src/hosts/sidebar/sidecar-server.mjs';
import {
  cancelBoardJob,
  listWorkspaceBoard,
  deleteBoardJob,
  readBoardJobDetail,
} from '../../src/hosts/sidebar/state.mjs';
import { workspaceTrajectoryDir } from '../../src/runtime/targets/config.mjs';
import { processIdentity } from '../../src/runtime/jobs/process-tree.mjs';
import { ROOT_DIR } from '../helpers/paths.mjs';
import {
  runCospanInHome,
  seedTrajectory,
  withTempWorkspace,
  withTempWorkspaces,
} from '../helpers/sidebar.mjs';
import { settle, withBoardDom } from '../helpers/board-dom.mjs';

const flow = { id: 'flow', target: 'flow', status: 'done' };
const child = { id: 'child', flow_id: flow.id, target: 'codex', status: 'done' };

test('unqualified multi-root actions resolve the parent before a child-only family', async () => {
  await withTempWorkspaces(2, async ({ repos }) => {
    const [first, second] = repos.map((dir) => fs.realpathSync.native(dir));
    seedTrajectory(first, [{ ...child, cwd: first }]);
    seedTrajectory(second, [{ ...flow, cwd: second }]);
    const sidecar = await startSidecarServer({ quiet: true, token: 'fixture' });
    const q = new URLSearchParams({ id: flow.id });
    for (const root of [first, second]) q.append('workspace', root);
    try {
      const detail = await fetch(`${sidecar.url}/api/job?${q}`, {
        headers: { 'X-Sidecar-Token': 'fixture' },
      });
      assert.equal(detail.status, 200);
      assert.equal((await detail.json()).job.workspace_root, second);
      for (const action of ['cancel', 'delete']) {
        const res = await fetch(`${sidecar.url}/api/${action}?${q}`, {
          method: 'POST',
          headers: { 'X-Sidecar-Token': 'fixture' },
        });
        assert.equal(res.status, 200);
        const result = await res.json();
        assert.equal(result.ok, true);
        if (action === 'delete') assert.deepEqual(result.deleted_ids, [flow.id]);
      }
      assert.equal(resolveSidebarJobRoot([first, second], null, flow.id), first);
      assert.equal(readBoardJobDetail(first, child.id).ok, true);
    } finally {
      await sidecar.close();
    }
  });
});

test('placeholder deletion follows the server owner across repos', async () => {
  await withTempWorkspaces(2, async ({ repos }) => {
    const [owner, other] = repos.map((dir) => fs.realpathSync.native(dir)).sort();
    seedTrajectory(owner, [{ ...child, cwd: owner, started_at: '2026-02-01' }]);
    seedTrajectory(other, [
      { ...child, cwd: other, id: 'oldest', started_at: '2026-01-01', caller_session_id: 's' },
    ]);
    const roots = [other, owner];
    const options = { callerSessionId: 's' };
    const session = listWorkspaceBoard(roots, { ...options, scope: 'session' });
    assert.deepEqual(
      session.jobs.map((j) => j.flow_owner_root),
      [owner, owner]
    );
    for (const ordering of [roots, [...roots].reverse()]) {
      const page = listWorkspaceBoard(ordering, { repo: owner, limit: 1 });
      assert.equal(page.jobs.length, 2);
      assert.ok(page.jobs.every((j) => j.flow_owner_root === owner));
      assert.deepEqual(listWorkspaceBoard(ordering, { repo: other }).jobs, []);
    }
    assert.equal(resolveSidebarJobRoot(roots, other, flow.id), null);
    await withBoardDom(async ({ CospanBoard, container }) => {
      const requests = [];
      const board = CospanBoard.mount(container, {
        host: 'agy',
        getInitialState: () => ({ sessionId: 's' }),
        fetchRepos: async () => listGlobalRepos(roots, options),
        fetchBoard: async (fields) => listWorkspaceBoard(roots, { ...options, ...fields }),
        deleteJob: async (id, repo) => {
          requests.push([id, repo]);
          const root = resolveSidebarJobRoot(roots, repo, id);
          return root ? deleteBoardJob(root, id, { includeFlowRepos: true }) : { ok: false };
        },
      });
      try {
        await settle();
        board.openFlow(flow.id);
        await settle();
        container.querySelector('.fp-stop').click();
        assert.deepEqual(requests, []);
        container.querySelector('.fp-stop').click();
        await settle();
        assert.deepEqual(requests, [[flow.id, owner]]);
        assert.deepEqual(listWorkspaceBoard(roots).jobs, []);
      } finally {
        board.destroy();
      }
    });
  });
});

test('a bare family keeps its placeholder owner when a different worktree is pinned', async () => {
  await withTempWorkspaces(1, async ({ home }) => {
    const tmp = fs.realpathSync.native(home);
    const [early, middle, late] = ['a', 'm', 'z'].map((name) => path.join(tmp, name));
    const bare = path.join(tmp, 'bare.git');
    const index = path.join(home, 'repo-index');
    fs.mkdirSync(index);
    execFileSync('git', ['init', '--bare', '-q', bare], { windowsHide: true });
    for (const root of [early, middle, late]) {
      fs.mkdirSync(root);
      seedTrajectory(root, [{ ...child, id: path.basename(root), cwd: root }]);
    }
    fs.writeFileSync(
      path.join(index, 'bare.json'),
      JSON.stringify({
        common_git_dir: bare,
        trajectories: [early, late].map((root) => ({
          workspace_root: root,
          trajectory_dir: workspaceTrajectoryDir(root),
        })),
      })
    );
    for (const pin of [early, middle, late]) {
      const { repos } = listGlobalRepos(pin);
      const owning = repos.find((r) => r.total);
      assert.equal(owning.workspace_root, bare);
      const page = listWorkspaceBoard(pin, { repo: bare, limit: 1 });
      assert.deepEqual(
        page.jobs.map((j) => j.flow_owner_root),
        [bare, bare, bare]
      );
      assert.equal(resolveSidebarJobRoot(pin, bare, flow.id), bare);
    }
    const result = deleteBoardJob(bare, flow.id, { includeFlowRepos: true });
    assert.deepEqual(new Set(result.deleted_ids), new Set(['a', 'm', 'z']));
  });
});

test('a surviving child repo lists the finished flow after its parent repo is gone', async () => {
  await withTempWorkspaces(2, async ({ repos, home }) => {
    const [active, living] = repos.map((dir) => fs.realpathSync.native(dir));
    const gone = path.join(fs.realpathSync.native(home), 'removed-checkout');
    seedTrajectory(gone, [
      { ...flow, cwd: gone },
      { id: 'unrelated', cwd: gone, target: 'agy', status: 'done' },
    ]);
    seedTrajectory(living, [{ ...child, cwd: living }]);
    const { repos: index } = listGlobalRepos(active);
    assert.deepEqual(
      index.map((r) => [r.workspace_root, r.total]),
      [
        [active, 0],
        [living, 1],
      ]
    );
    const { jobs } = listWorkspaceBoard(active, { repo: living, limit: 1 });
    assert.deepEqual(new Set(jobs.map((j) => j.id)), new Set([flow.id, child.id]));
    for (const requested of [gone, living]) {
      const root = resolveSidebarJobRoot(active, requested, flow.id);
      assert.equal(root, gone);
      assert.equal(readBoardJobDetail(root, flow.id).job.workspace_root, gone);
    }
    const deleted = deleteBoardJob(gone, flow.id, { includeFlowRepos: true });
    assert.deepEqual(new Set(deleted.deleted_ids), new Set([flow.id, child.id]));
    assert.equal(readBoardJobDetail(gone, 'unrelated').ok, true);
  });
});

test('Session count and cards share legacy attribution and prefer state headers', async (t) => {
  await withTempWorkspaces(2, async ({ repos, home }) => {
    const [active, remote] = repos.map((dir) => fs.realpathSync.native(dir));
    const spec = (name, session) => {
      const file = path.join(home, name + '.spec.json');
      fs.writeFileSync(file, JSON.stringify({ prompt: name, caller_session_id: session }));
      return file;
    };
    const solo = spec('solo', 'legacy');
    const nested = spec('nested', 'legacy');
    const conflict = spec('conflict', 'legacy');
    const unattributed = spec('no-session', null);
    const missing = path.join(home, 'missing.spec.json');
    const record = (id, fields) => ({ id, target: 'agy', status: 'done', cwd: remote, ...fields });
    const records = [
      record('solo', { spec_file: solo }),
      record(flow.id, { ...flow, caller_session_id: 'elsewhere' }),
      record('nested', { flow_id: flow.id, spec_file: nested, caller_session_id: null }),
      record('sibling', { flow_id: flow.id }),
      record('other', { caller_session_id: 'other', spec_file: conflict }),
      record('no-session', { spec_file: unattributed }),
      record('missing', { spec_file: missing }),
    ];
    seedTrajectory(remote, records);
    const reads = [];
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (String(file).endsWith('.spec.json')) reads.push(file);
      return read(file, ...args);
    });
    listGlobalRepos(active);
    assert.deepEqual(reads, []);
    const options = { callerSessionId: 'legacy' };
    assert.equal(listGlobalRepos(active, options).session_count, 2);
    assert.deepEqual(reads.sort(), [nested, solo, unattributed].sort());
    reads.length = 0;
    const board = listWorkspaceBoard(active, { ...options, scope: 'session' });
    assert.deepEqual(
      new Set(board.jobs.map((j) => j.id)),
      new Set(['solo', 'nested', 'flow', 'sibling'])
    );
    assert.equal(board.jobs.find((j) => j.id === 'solo').caller_session_id, 'legacy');
    assert.ok(board.jobs.find((j) => j.id === 'nested').caller_match);
    assert.ok(board.jobs.find((j) => j.id === flow.id).caller_match);
    assert.equal(listGlobalRepos(active, options).session_count, 2);
    assert.deepEqual(reads, []);
    records[0].caller_session_id = 'different-session';
    seedTrajectory(remote, records);
    assert.equal(listGlobalRepos(active, options).session_count, 1);
    const newSession = listWorkspaceBoard(active, {
      scope: 'session',
      callerSessionId: 'different-session',
    });
    assert.deepEqual(
      newSession.jobs.map((j) => [j.id, j.caller_session_id]),
      [['solo', 'different-session']]
    );
    assert.deepEqual(reads, [], 'rewriting one header must not reread any unchanged specs');
    // Changing the artifact path invalidates only that job's metadata.
    const replacement = spec('nested-replacement', 'replacement-session');
    records[2].spec_file = replacement;
    seedTrajectory(remote, records);
    assert.equal(listGlobalRepos(active, options).session_count, 0);
    assert.equal(
      listGlobalRepos(active, { callerSessionId: 'replacement-session' }).session_count,
      1
    );
    assert.deepEqual(reads, [replacement]);

    reads.length = 0;
    spec('nested-replacement', 'edited-in-place');
    records[0].finished_at = '2026-01-02';
    seedTrajectory(remote, records);
    const edited = listWorkspaceBoard(active, {
      scope: 'session',
      callerSessionId: 'edited-in-place',
    });
    assert.equal(edited.jobs.find((j) => j.id === 'nested').caller_session_id, 'edited-in-place');
    assert.deepEqual(reads, [replacement]);
  });
});

test('board filters kind before slicing and repos report kind counts & temp dirs', async () => {
  await withTempWorkspaces(2, async ({ repos: [idleTemp, runningTemp] }) => {
    const idleReal = fs.realpathSync.native(idleTemp);
    const runReal = fs.realpathSync.native(runningTemp);
    const records = [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `job-${i}`,
        target: 'codex',
        status: 'done',
        cwd: idleReal,
        started_at: new Date(Date.UTC(2026, 2, 10) - i * 60_000).toISOString(),
      })),
      {
        id: 'flow-old',
        target: 'flow',
        status: 'done',
        cwd: idleReal,
        started_at: '2026-01-02T00:00:00.000Z',
      },
      {
        id: 'flow-old-child',
        target: 'agy',
        status: 'done',
        flow_id: 'flow-old',
        cwd: idleReal,
        started_at: '2026-01-02T00:00:01.000Z',
      },
      {
        id: 'orphan-child',
        target: 'claude',
        status: 'done',
        flow_id: 'flow-placeholder',
        cwd: idleReal,
        started_at: '2026-01-01T00:00:00.000Z',
      },
    ];
    seedTrajectory(idleReal, records);
    seedTrajectory(runReal, [
      {
        id: 'live-temp-job',
        target: 'agy',
        status: 'running',
        pid: process.pid,
        cwd: runReal,
        started_at: '2026-03-01T00:00:00.000Z',
      },
    ]);

    // When pinned is outside OS temp, idle temp dirs are temporary; running ones are not.
    const index = listGlobalRepos(ROOT_DIR);
    const idleEntry = index.repos.find((r) => r.workspace_root === idleReal);
    const runEntry = index.repos.find((r) => r.workspace_root === runReal);
    assert.equal(idleEntry.temporary, true);
    assert.equal(runEntry.temporary, false);
    assert.deepEqual(idleEntry.counts, {
      flow: { total: 2, running: 0 },
      job: { total: 10, running: 0 },
    });
    assert.deepEqual(runEntry.counts, {
      flow: { total: 0, running: 0 },
      job: { total: 1, running: 1 },
    });

    // When pinned workspace itself is inside OS temp, temp classification stays disabled.
    const tempPinned = listGlobalRepos(idleReal);
    assert.equal(
      tempPinned.repos.every((r) => !r.temporary),
      true
    );

    // Server-side kind pagination slices matching groups before computing remaining.
    const flowPage = listWorkspaceBoard(ROOT_DIR, { repo: idleReal, kind: 'flow', limit: 1 });
    assert.deepEqual(flowPage.jobs.map((j) => j.id).sort(), ['flow-old', 'flow-old-child']);
    assert.equal(flowPage.remaining, 1);

    const allFlows = listWorkspaceBoard(ROOT_DIR, { repo: idleReal, kind: 'flow', limit: 8 });
    assert.deepEqual(allFlows.jobs.map((j) => j.id).sort(), [
      'flow-old',
      'flow-old-child',
      'orphan-child',
    ]);
    assert.equal(allFlows.remaining, 0);

    const jobPage = listWorkspaceBoard(ROOT_DIR, { repo: idleReal, kind: 'job', limit: 3 });
    assert.equal(jobPage.jobs.length, 3);
    assert.equal(jobPage.remaining, 7);
    assert.equal(
      jobPage.jobs.every((j) => j.target !== 'flow' && !j.flow_id),
      true
    );

    const zeroFlows = listWorkspaceBoard(ROOT_DIR, { repo: runReal, kind: 'flow', limit: 8 });
    assert.deepEqual(zeroFlows.jobs, []);
    assert.equal(zeroFlows.remaining, 0);
  });
});

function staleWorker(identity) {
  const { pid } = identity;
  const started_at = '2000-01-01T00:00:00Z';
  const born = identity.born.startsWith('ticks:') ? 'ticks:0' : started_at;
  return { pid, status: 'running', started_at, worker_identity: { pid, born } };
}

test('a reused PID neither pins a flow nor prevents cancel and delete', async () => {
  await withTempWorkspaces(2, async ({ repos, home }) => {
    const [owner, remote] = repos.map((dir) => fs.realpathSync.native(dir));
    const stale = staleWorker(processIdentity(process.pid));
    const spec = path.join(home, 'stale.spec.json');
    const file = seedTrajectory(owner, [{ ...flow, ...stale, cwd: owner, spec_file: spec }]);
    const remoteFile = seedTrajectory(remote, [{ ...child, ...stale, cwd: remote }]);
    const roots = [owner, remote];
    const options = { includeFlowRepos: true };
    assert.ok(listGlobalRepos(roots).repos.every((r) => r.running === 0));
    const page = listWorkspaceBoard(roots, { repo: owner });
    assert.equal(page.jobs.length, 2);
    assert.ok(page.jobs.every((j) => j.status === 'error' && j.reason === 'worker_pid_reused'));
    assert.equal(JSON.parse(fs.readFileSync(file)).jobs[0].status, 'running');
    const observed = runCospanInHome(['observe', flow.id], { cwd: owner, home });
    assert.equal(observed.code, 3, observed.stderr);
    assert.equal(JSON.parse(observed.stdout).status, 'error');
    assert.equal(JSON.parse(observed.stdout).reason, 'worker_pid_reused');

    const result = await cancelBoardJob(owner, flow.id, options);
    assert.equal(result.ok, true, result.message);
    assert.equal(result.status, 'error');
    assert.equal(fs.existsSync(spec + '.cancel'), false);
    for (const stateFile of [file, remoteFile]) {
      const [job] = JSON.parse(fs.readFileSync(stateFile)).jobs;
      assert.equal(job.status, 'error');
      assert.equal(job.reason, 'worker_pid_reused');
      assert.ok(Number.isFinite(Date.parse(job.finished_at)));
    }
    assert.deepEqual(deleteBoardJob(owner, flow.id, options).deleted_ids, [child.id, flow.id]);
  });
});

test('direct deletion protects live workers but releases a reused PID without cancel', () =>
  withTempWorkspace(({ repo, home }) => {
    const owner = fs.realpathSync.native(repo);
    const identity = processIdentity(process.pid);
    const spec = path.join(home, 'direct.spec.json');
    const job = {
      ...flow,
      pid: process.pid,
      worker_identity: identity,
      cwd: owner,
      spec_file: spec,
    };
    fs.writeFileSync(spec, '{}');

    // A worker may still be exiting, even if the parent reports a child's PID reuse.
    for (const fields of [
      { status: 'running' },
      { status: 'done' },
      { status: 'error', reason: 'worker_pid_reused' },
      { status: 'running', worker_identity: null },
      { status: 'running', worker_identity: { pid: process.pid, born: '2026-09-12T21:05:00...' } },
    ]) {
      seedTrajectory(owner, [{ ...job, ...fields }]);
      assert.equal(deleteBoardJob(owner, job.id).status, 'running');
      assert.equal(fs.existsSync(spec), true);
    }

    seedTrajectory(owner, [{ ...job, ...staleWorker(identity) }]);
    assert.equal(deleteBoardJob(owner, job.id).ok, true);
    assert.equal(fs.existsSync(spec), false);
  }));

test('manual continuation links to a flow with the old block and new confirmation', async () => {
  await withTempWorkspace(async ({ repo }) => {
    const root = fs.realpathSync.native(repo);
    const dir = path.join(workspaceTrajectoryDir(root), 'jobs');
    fs.mkdirSync(dir, { recursive: true });
    const spec = path.join(dir, 'flow.spec.json');
    const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
    fs.writeFileSync(spec, JSON.stringify({ flow_name: 'ship', prompt: 'Ship this' }));
    fs.writeFileSync(
      path.join(dir, 'flow.trace.json'),
      JSON.stringify({
        steps: [
          { stage: 'review:eval0', jobId: 'old', verdict: 'blocked' },
          {
            stage: 'override',
            role: 'host',
            target: 'host',
            resumeStage: 'review',
            startedAt: at(2),
          },
          { stage: 'review:fix1', jobId: 'fix' },
          { stage: 'review:eval1', jobId: 'new', verdict: 'pass' },
        ],
      })
    );
    const member = (id, stage, n) => ({
      ...child,
      id,
      flow_stage: stage,
      parent_job_id: flow.id,
      started_at: at(n),
      cwd: root,
    });
    seedTrajectory(root, [
      { ...flow, spec_file: spec, cwd: root, started_at: at(2) },
      member('old', 'review:eval0', 1),
      member('fix', 'review:fix1', 3),
      member('new', 'review:eval1', 4),
      {
        id: 'manual',
        cwd: root,
        started_at: at(5),
        target: 'codex',
        status: 'done',
        continued_from: 'fix',
        origin_flow_id: flow.id,
      },
    ]);
    const jobs = listWorkspaceBoard(root).jobs;
    assert.equal(jobs.find((j) => j.id === 'manual').origin_flow_id, flow.id);
    await withBoardDom(async ({ CospanBoard, container }) => {
      const board = CospanBoard.mount(container, {
        host: 'agy',
        fetchRepos: async () => listGlobalRepos([root]),
        fetchBoard: async () => ({ jobs }),
        fetchDetail: async (id) => readBoardJobDetail(root, id),
      });
      try {
        await settle();
        const cards = container.querySelectorAll('.cospan-task-summary');
        assert.equal(cards.length, 2);
        assert.match(cards[0].textContent, /Origin flow|来源流程/);
        cards[0].click();
        await settle();
        container.querySelector('button.cospan-meta-chip').click();
        await settle();
        const stage = container.querySelector('.fp-stage');
        assert.equal(stage.dataset.state, 'done');
        assert.match(
          stage.textContent,
          /Blocked.*Host override.*Fix 1.*Pass|阻塞.*人工裁决.*修复 1.*通过/
        );
        assert.ok(
          stage.querySelector('.fp-row.is-ghost .fp-label'),
          'trace-only override row renders inside aligned .fp-row.is-ghost layout'
        );
        assert.equal(container.querySelector('.fp-result.is-blocked'), null);
      } finally {
        board.destroy();
      }
    });
  });
});

test('retrying a parallel sibling keeps reused sibling blocked and preserves layout', async () => {
  await withTempWorkspace(async ({ repo }) => {
    const root = fs.realpathSync.native(repo);
    const dir = path.join(workspaceTrajectoryDir(root), 'jobs');
    fs.mkdirSync(dir, { recursive: true });
    const spec = path.join(dir, 'flow.spec.json');
    const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
    fs.writeFileSync(spec, JSON.stringify({ flow_name: 'ship', prompt: 'Ship this' }));
    fs.writeFileSync(
      path.join(dir, 'flow.trace.json'),
      JSON.stringify({
        steps: [
          { stage: 'plan', role: 'analyst-1', jobId: 'a1', checkpointIndex: 0, startedAt: at(1) },
          {
            stage: 'plan',
            role: 'analyst-2',
            jobId: 'a2',
            checkpointIndex: 1,
            status: 'error',
            startedAt: at(1),
          },
          {
            stage: 'review:eval0',
            role: 'evaluator',
            jobId: 'rev',
            checkpointIndex: 2,
            verdict: 'blocked',
            startedAt: at(2),
          },
          {
            stage: 'resume',
            role: 'host',
            target: 'host',
            resumeStage: 'plan',
            checkpointIndex: 1,
            startedAt: at(3),
          },
          { stage: 'plan', role: 'analyst-2', jobId: 'a2b', checkpointIndex: 1, startedAt: at(4) },
          {
            stage: 'plan',
            role: 'synthesizer',
            jobId: 'syn',
            checkpointIndex: 3,
            startedAt: at(5),
          },
        ],
      })
    );
    const member = (id, stage, role, n, status = 'done') => ({
      ...child,
      id,
      flow_stage: stage,
      flow_role: role,
      parent_job_id: flow.id,
      started_at: at(n),
      status,
      cwd: root,
    });
    seedTrajectory(root, [
      { ...flow, spec_file: spec, cwd: root, status: 'attention', started_at: at(3) },
      member('a1', 'plan', 'analyst-1', 1),
      member('a2', 'plan', 'analyst-2', 1, 'error'),
      member('rev', 'review:eval0', 'evaluator', 2),
      member('a2b', 'plan', 'analyst-2', 4),
      member('syn', 'plan', 'synthesizer', 5),
    ]);
    const jobs = listWorkspaceBoard(root).jobs;
    await withBoardDom(async ({ CospanBoard, container }) => {
      const board = CospanBoard.mount(container, {
        host: 'agy',
        fetchRepos: async () => listGlobalRepos([root]),
        fetchBoard: async () => ({ jobs }),
        fetchDetail: async (id) => readBoardJobDetail(root, id),
      });
      try {
        await settle();
        container.querySelector('.cospan-task-summary').click();
        await settle();
        const stages = [...container.querySelectorAll('.fp-stage')];
        const plan = stages.find((s) => s.textContent.includes('plan'));
        const review = stages.find((s) => s.textContent.includes('review'));
        assert.equal(plan.dataset.state, 'done');
        assert.ok(plan.querySelector('.fp-par'), 'resumed synthesize preserves parallel bracket');
        assert.equal(
          review.dataset.state,
          'blocked',
          'reused sibling review stays blocked instead of turning done by timestamp'
        );
        assert.ok(container.querySelector('.fp-result.is-blocked'));
      } finally {
        board.destroy();
      }
    });
  });
});
