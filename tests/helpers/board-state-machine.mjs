import { deferred, history, repoInfo, settle } from './board-dom.mjs';

function buildStateMachineFixture() {
  const app = '/work/app';
  const lib = '/work/lib';
  const live = '/work/live';
  const tmpIdle = '/tmp/scratch-a';
  const tmpLive = '/tmp/scratch-live';
  const jobsByRepo = new Map([
    [
      app,
      [
        ...history(app, 9).map((j, i) => ({
          ...j,
          caller_match: i === 0,
          started_at: new Date(Date.UTC(2026, 1, 10) - i * 60_000).toISOString(),
        })),
        {
          id: 'app-flow-1',
          target: 'flow',
          model: 'review',
          status: 'done',
          workspace_root: app,
          caller_match: true,
          started_at: '2026-01-02T00:00:00.000Z',
          prompt_preview: 'Old flow 1',
        },
        {
          id: 'app-flow-1-child',
          target: 'codex',
          status: 'done',
          flow_id: 'app-flow-1',
          parent_job_id: 'app-flow-1',
          workspace_root: app,
          started_at: '2026-01-02T00:00:01.000Z',
        },
        {
          id: 'app-flow-2',
          target: 'flow',
          model: 'dev',
          status: 'done',
          workspace_root: app,
          started_at: '2026-01-01T00:00:00.000Z',
          prompt_preview: 'Old flow 2',
        },
      ],
    ],
    [lib, history(lib, 12)],
    [
      live,
      [
        {
          id: 'live-run-1',
          target: 'agy',
          status: 'running',
          workspace_root: live,
          started_at: '2026-02-11T00:00:00.000Z',
          prompt_preview: 'Running task',
        },
        {
          id: 'live-flow-1',
          target: 'flow',
          model: 'dev',
          status: 'done',
          workspace_root: live,
          started_at: '2026-02-10T00:00:00.000Z',
          prompt_preview: 'Live repo flow',
        },
      ],
    ],
    [tmpIdle, history(tmpIdle, 3)],
    [
      tmpLive,
      [
        {
          id: 'tmp-run-1',
          target: 'codex',
          status: 'running',
          workspace_root: tmpLive,
          started_at: '2026-02-12T00:00:00.000Z',
          prompt_preview: 'Running temp task',
        },
      ],
    ],
  ]);
  return { app, lib, live, tmpIdle, tmpLive, jobsByRepo };
}

function groupFixtureJobs(jobs) {
  const byId = new Map();
  for (const job of jobs) {
    const isFlow = job.target === 'flow' || Boolean(job.flow_id && job.flow_id !== job.id);
    const id = job.target === 'flow' ? job.id : job.flow_id || job.id;
    let g = byId.get(id);
    if (!g) {
      g = { id, kind: isFlow ? 'flow' : 'job', running: false, started: 0, members: [] };
      byId.set(id, g);
    } else if (isFlow) g.kind = 'flow';
    g.members.push(job);
    if (job.status === 'running') g.running = true;
    const ms = Date.parse(job.started_at || '') || 0;
    g.started = job.id === id ? ms : g.started || ms;
  }
  return [...byId.values()];
}

function repoSummaryFor(root, jobs, pinned, temporary) {
  const groups = groupFixtureJobs(jobs);
  const counts = { flow: { total: 0, running: 0 }, job: { total: 0, running: 0 } };
  let running = 0;
  for (const g of groups) {
    const r = Number(g.running);
    running += r;
    counts[g.kind].total += 1;
    counts[g.kind].running += r;
  }
  return repoInfo(root, groups.length, { pinned, running, counts, temporary });
}

function assertAllScopeInvariants(assert, listEl, expectedByRepo, activeKind, tmpLive, label) {
  const directCards = [...listEl.children].filter((n) => n.classList.contains('cospan-task-card'));
  assert.equal(directCards.length, 0, `${label}: no direct cards in All`);
  const tempToggle = listEl.querySelector('.cospan-temp-toggle');
  const tempBody = listEl.querySelector('.cospan-temp-body');
  if (tempToggle && tempToggle.getAttribute('aria-expanded') === 'false') {
    assert.equal(tempBody.hidden, true, `${label}: temp body hidden`);
    assert.equal(tempBody.querySelectorAll('.cospan-repo').length, 0, `${label}: temp empty`);
  }
  if (!expectedByRepo.get(tmpLive)?.temporary) {
    assert.equal(
      listEl.querySelector(`.cospan-temp-body [data-repo="${tmpLive}"]`),
      null,
      `${label}: running temp repo stays outside temp group`
    );
  }
  for (const sec of listEl.querySelectorAll('.cospan-repo')) {
    const repo = sec.dataset.repo;
    const info = expectedByRepo.get(repo);
    const expectedTotal = activeKind === 'all' ? info.total : info.counts[activeKind].total;
    assert.equal(
      sec.querySelector('.cospan-repo-total').textContent,
      String(expectedTotal),
      `${label}: badge count for ${repo} (${activeKind})`
    );
    const expanded =
      sec.querySelector('.cospan-repo-toggle').getAttribute('aria-expanded') === 'true';
    const body = sec.querySelector('.cospan-repo-body');
    assert.equal(body.hidden, !expanded, `${label}: body hidden matches aria-expanded`);
    if (!expanded) {
      assert.equal(body.querySelectorAll('.cospan-task-card').length, 0, `${label}: closed`);
    } else if (expectedTotal === 0) {
      const more = [...body.querySelectorAll('.cospan-repo-page')].find((b) =>
        /more|再加载/iu.test(b.textContent)
      );
      assert.equal(more, undefined, `${label}: no Show more when 0 matching items`);
    }
  }
}

function assertBoardInvariants(assert, container, repoEntries, tmpLive, label) {
  const boardEl = container.querySelector('.cospan-board');
  const scrollEl = container.querySelector('.cospan-scroll');
  const pageWrap = container.querySelector('.fp-wrap');
  const errBanner = container.querySelector('.cospan-error-banner');
  assert.equal(errBanner.hidden, true, `${label}: unexpected error "${errBanner.textContent}"`);
  const isPage = boardEl.dataset.view === 'page';
  assert.equal(pageWrap.hidden, !isPage, `${label}: pageWrap visibility`);
  assert.equal(scrollEl.hidden, isPage, `${label}: scrollEl visibility`);
  const scopes = container.querySelectorAll('.cospan-seg-btn');
  const inSession = scopes[0].getAttribute('aria-selected') === 'true';
  assert.equal(scopes[1].getAttribute('aria-selected'), String(!inSession), `${label}: tabs`);
  const kindBtns = [...container.querySelectorAll('.cospan-kind-btn')];
  const activeKind = ['all', 'flow', 'job'][
    kindBtns.findIndex((b) => b.getAttribute('aria-selected') === 'true')
  ];
  assert.ok(activeKind, `${label}: one kind tab selected`);
  const listEl = container.querySelector('.cospan-task-list');
  if (inSession) {
    assert.equal(listEl.querySelectorAll('.cospan-repo').length, 0, `${label}: no repos`);
    assert.equal(listEl.querySelectorAll('.cospan-temp-group').length, 0, `${label}: no temp`);
  } else {
    const expectedByRepo = new Map(repoEntries().map((r) => [r.workspace_root, r]));
    assertAllScopeInvariants(assert, listEl, expectedByRepo, activeKind, tmpLive, label);
  }
  for (const card of listEl.querySelectorAll('.cospan-task-card')) {
    if (activeKind !== 'all') {
      assert.equal(card.dataset.kind, activeKind, `${label}: card kind matches filter`);
    }
    if (card.dataset.open === 'false') {
      assert.equal(card.querySelector('.cospan-task-detail'), null, `${label}: closed detail`);
    }
  }
}

function computeFixtureBoard(jobsByRepo, app, sessionMode, opts) {
  const kind = opts.kind === 'flow' || opts.kind === 'job' ? opts.kind : 'all';
  if (opts.scope === 'session') {
    if (sessionMode !== 's1') return { workspace: app, jobs: [], remaining: 0 };
    const groups = groupFixtureJobs(jobsByRepo.get(app)).filter((g) =>
      g.members.some((j) => j.caller_match)
    );
    return { workspace: app, jobs: groups.flatMap((g) => g.members), remaining: 0 };
  }
  const raw = groupFixtureJobs(jobsByRepo.get(opts.repo) || []);
  const filtered = kind === 'all' ? raw : raw.filter((g) => g.kind === kind);
  const running = filtered.filter((g) => g.running);
  const recent = filtered
    .filter((g) => !g.running)
    .sort((a, b) => b.started - a.started || b.id.localeCompare(a.id));
  const limit = Number.isInteger(opts.limit) ? opts.limit : recent.length;
  const page = recent.slice(0, limit);
  const focusIdx = opts.focusId ? recent.findIndex((g) => g.id === opts.focusId) : -1;
  if (focusIdx >= page.length) page.push(recent[focusIdx]);
  const remaining = Math.max(0, recent.length - page.length);
  return { workspace: app, jobs: [...running, ...page].flatMap((g) => g.members), remaining };
}

function createStateMachineAdapter() {
  const { app, lib, live, tmpIdle, tmpLive, jobsByRepo } = buildStateMachineFixture();
  let notify = null;
  let sessionMode = 's1';
  let holdBoard = null;
  const boardCalls = [];
  const repoEntries = () => {
    const tmpLiveJobs = jobsByRepo.get(tmpLive);
    const tmpLiveRunning = tmpLiveJobs.some((j) => j.status === 'running');
    return [
      repoSummaryFor(app, jobsByRepo.get(app), true, false),
      repoSummaryFor(live, jobsByRepo.get(live), false, false),
      repoSummaryFor(tmpLive, tmpLiveJobs, false, !tmpLiveRunning),
      repoSummaryFor(lib, jobsByRepo.get(lib), false, false),
      repoSummaryFor(tmpIdle, jobsByRepo.get(tmpIdle), false, true),
    ];
  };
  const adapter = {
    host: 'agy',
    getInitialState: () => ({ workspaceLabel: app, sessionId: sessionMode }),
    subscribe: (cb) => {
      notify = cb;
      return () => {};
    },
    fetchRepos: async () => {
      const repos = repoEntries();
      const sessionCount =
        sessionMode === 's1'
          ? groupFixtureJobs(jobsByRepo.get(app)).filter((g) =>
              g.members.some((j) => j.caller_match)
            ).length
          : 0;
      return { repos, session_count: sessionCount };
    },
    fetchBoard: async (opts = {}) => {
      boardCalls.push(opts);
      const result = computeFixtureBoard(jobsByRepo, app, sessionMode, opts);
      if (holdBoard && opts.repo === holdBoard.repo && opts.kind === holdBoard.kind) {
        const gate = holdBoard.gate;
        holdBoard = null;
        await gate.promise;
      }
      return result;
    },
    fetchDetail: async (id) => ({
      ok: true,
      prompt: `Prompt for ${id}`,
      result_text: `Result for ${id}`,
    }),
  };
  return {
    adapter,
    repoEntries,
    roots: { app, lib, live, tmpIdle, tmpLive },
    boardCalls,
    finishTempLive() {
      jobsByRepo.get(tmpLive)[0].status = 'done';
    },
    holdNextBoard(repo, kind) {
      const gate = deferred();
      holdBoard = { repo, kind, gate };
      return gate;
    },
    switchWorkspace(nextSession, nextWorkspace) {
      sessionMode = nextSession;
      notify({ sessionId: nextSession, workspaceLabel: nextWorkspace });
    },
  };
}

async function runTempAndFlowSteps(assert, container, board, ctx, step, check) {
  const { roots, boardCalls, finishTempLive, switchWorkspace } = ctx;
  const scopeBtn = (i) => container.querySelectorAll('.cospan-seg-btn')[i];
  const kindBtn = (i) => container.querySelectorAll('.cospan-kind-btn')[i];
  const repoSec = (r) => container.querySelector(`[data-repo="${r}"]`);
  await step('expand tmpLive card then transition running -> idle while reading', async () => {
    repoSec(roots.tmpLive).querySelector('.cospan-task-summary').click();
    await settle();
    finishTempLive();
    await board.refresh();
  });
  assert.ok(repoSec(roots.tmpLive).querySelector('.cospan-task-detail'));
  await step('closing tmpLive card tucks it into Temporary with zero polling', async () => {
    repoSec(roots.tmpLive).querySelector('.cospan-task-summary').click();
    await settle();
    await board.refresh();
    const before = boardCalls.length;
    await board.refresh();
    assert.equal(
      boardCalls.slice(before).some((c) => c.repo === roots.tmpLive),
      false
    );
  });
  await step('open Temporary disclosure and expand idle temp repo', async () => {
    container.querySelector('.cospan-temp-toggle').click();
    await settle();
    repoSec(roots.tmpIdle).querySelector('.cospan-repo-toggle').click();
  });
  assert.equal(repoSec(roots.tmpIdle).querySelectorAll('.cospan-task-card').length, 3);
  await step('lang toggle switches temp & kind labels', () =>
    container.querySelector('.cospan-lang-btn').click()
  );
  assert.match(container.querySelector('.cospan-temp-label').textContent, /临时目录 \(2\)/u);
  await step('collapse Temporary stops polling hidden temp repo', async () => {
    container.querySelector('.cospan-temp-toggle').click();
    await settle();
    const before = boardCalls.length;
    await board.refresh();
    assert.equal(
      boardCalls.slice(before).some((c) => c.repo === roots.tmpIdle),
      false
    );
  });
  await step('Session kind switch -> All refreshes for new kind', async () => {
    scopeBtn(0).click();
    await settle();
    kindBtn(1).click();
    await settle();
    scopeBtn(1).click();
  });
  await step('openFlow, refresh, closeFlow', async () => {
    board.openFlow('app-flow-1');
    await settle();
    await board.refresh();
    check('during openFlow');
    container.querySelector('.fp-back').click();
  });
  await step('workspaceChange -> refresh -> kind all', async () => {
    switchWorkspace('s2', roots.lib);
    await settle();
    await board.refresh();
    kindBtn(0).click();
  });
}

export async function runBoardStateMachineSuite(assert, CospanBoard, container) {
  const ctx = createStateMachineAdapter();
  const { adapter, repoEntries, roots, holdNextBoard } = ctx;
  const board = CospanBoard.mount(container, adapter);
  const check = (name) =>
    assertBoardInvariants(assert, container, repoEntries, roots.tmpLive, name);
  const step = async (name, fn) => {
    await fn();
    await settle();
    check(name);
  };
  const scopeBtn = (i) => container.querySelectorAll('.cospan-seg-btn')[i];
  const kindBtn = (i) => container.querySelectorAll('.cospan-kind-btn')[i];
  const repoSec = (r) => container.querySelector(`[data-repo="${r}"]`);
  try {
    await step('initial session load', () => {});
    await step('Session -> All', () => scopeBtn(1).click());
    await step('All -> Session', () => scopeBtn(0).click());
    await step('Session -> All reparents cached cards', () => scopeBtn(1).click());
    await step('expand card in All', () =>
      repoSec(roots.app).querySelector('.cospan-task-summary').click()
    );
    await step('All -> Session -> All with expanded card', async () => {
      scopeBtn(0).click();
      await settle();
      scopeBtn(1).click();
    });
    const slowFlow = holdNextBoard(roots.app, 'flow');
    kindBtn(1).click();
    assert.equal(repoSec(roots.app).querySelector('.cospan-repo-hint'), null);
    assert.equal(
      repoSec(roots.app).querySelector('.cospan-repo-toggle').getAttribute('aria-busy'),
      'true'
    );
    await step('mid-flight kind switch supersedes slow prior fetch', async () => {
      kindBtn(2).click();
      await settle();
      slowFlow.resolve();
    });
    await step('kind -> flow pulls page-2 flows to page 1', () => kindBtn(1).click());
    assert.equal(repoSec(roots.app).querySelectorAll('.cospan-task-card').length, 2);
    await step('expand lib repo with 0 flows shows emptyKindTitle', () =>
      repoSec(roots.lib).querySelector('.cospan-repo-toggle').click()
    );
    assert.equal(
      repoSec(roots.lib).querySelector('.cospan-repo-hint').textContent,
      'No flows here yet'
    );
    await step('kind -> job & showMore / showLess', async () => {
      kindBtn(2).click();
      await settle();
      repoSec(roots.lib).querySelector('.cospan-repo-page').click();
      await settle();
      assert.equal(repoSec(roots.lib).querySelectorAll('.cospan-task-card').length, 12);
      repoSec(roots.lib).querySelector('.cospan-repo-page').click();
    });
    await runTempAndFlowSteps(assert, container, board, ctx, step, check);
  } finally {
    board.destroy();
  }
}

export async function assertLegacyKindFallback(assert, CospanBoard, container) {
  const board = CospanBoard.mount(container, {
    fetchRepos: async () => ({
      repos: [repoInfo('/p', 9, { pinned: true })],
      session_count: 0,
    }),
    fetchBoard: async () => ({ jobs: history('/p', 8), remaining: 1 }),
  });
  try {
    await settle();
    container.querySelectorAll('.cospan-kind-btn')[1].click();
    await settle();
    const hint = container.querySelector('.cospan-repo-hint');
    assert.equal(hint.textContent, 'No flows on this page');
    container.querySelector('.cospan-lang-btn').click();
    assert.equal(hint.textContent, '本页没有流程');
  } finally {
    board.destroy();
  }
}
