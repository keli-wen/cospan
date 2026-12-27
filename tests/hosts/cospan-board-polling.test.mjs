import test from 'node:test';
import assert from 'node:assert/strict';
import {
  withBoardDom,
  liveReaderJob,
  readerDetail,
  mountPagedRepos,
  mountCutoffBoard,
  mountSwitchingBoard,
  collectActionTexts,
  settle,
  repoInfo,
  history,
  deferred,
  flowJobs,
  jobListing,
} from '../helpers/board-dom.mjs';
import {
  assertLegacyKindFallback,
  runBoardStateMachineSuite,
} from '../helpers/board-state-machine.mjs';

test('CospanBoard pauses when hidden/collapsed and resumes via visibility & observer', async () => {
  await withBoardDom(async ({ CospanBoard, container, timeouts, observers, setHidden }) => {
    let notify;
    const pending = [];
    let fetchCount = 0;
    const board = CospanBoard.mount(container, {
      host: 'dsh',
      getInitialState: () => ({ workspaceLabel: '', sessionId: 's1' }),
      subscribe: (cb) => {
        notify = cb;
        return () => {};
      },
      fetchRepos: () => {
        fetchCount++;
        return new Promise((resolve) => pending.push(resolve));
      },
      fetchBoard: async () => ({ jobs: [] }),
    });
    assert.equal(fetchCount, 1);
    assert.equal(observers.length, 1);

    // Hide document while fetch #1 is in flight and switch session: must NOT stall inFlight
    setHidden(true);
    notify({ sessionId: 's2' });
    pending.shift()({ repos: [], session_count: 0 });
    await settle();
    assert.equal(timeouts.size, 0);
    assert.equal(fetchCount, 1);

    // Showing document resumes immediately with fetch #2 and schedules 8s idle poll
    setHidden(false);
    assert.equal(fetchCount, 2);
    pending.shift()({ repos: [], session_count: 0 });
    await settle();
    assert.equal([...timeouts.values()].find((t) => !t.interval)?.ms, 8000);

    // Collapsing sidebar (empty rects + observer not intersecting) pauses polling
    observers[0].trigger(false);
    assert.equal(timeouts.size, 0);

    // Expanding sidebar resumes immediately via IntersectionObserver and uses 2s running poll
    observers[0].trigger(true);
    assert.equal(fetchCount, 3);
    pending.shift()({
      repos: [repoInfo('/w2', 1, { pinned: true, running: 1 })],
      session_count: 0,
    });
    await settle();
    assert.equal([...timeouts.values()].find((t) => !t.interval)?.ms, 2000);

    // Disconnecting container also prevents polling
    container.remove();
    observers[0].trigger(false);
    assert.equal(timeouts.size, 0);

    board.destroy();
    assert.equal(timeouts.size, 0);
    assert.equal(observers[0].disconnected, true);
    setHidden(false);
    assert.equal(fetchCount, 3);
  });
});

test('CospanBoard keeps detail DOM and scrollTop across running polls and updates', async () => {
  await withBoardDom(async ({ CospanBoard, copied, container }) => {
    let liveJob = liveReaderJob();
    const longReply2 = liveJob.latest_text + '\n- Step 11 streamed output';
    const board = CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: () => ({ workspaceLabel: '/ws', sessionId: 's1' }),
      ...jobListing(() => [liveJob]),
      fetchDetail: async () => readerDetail(liveJob),
    });
    await settle();

    // Expand job card, then expand both query and reply viewports and scroll them down
    container.querySelector('.cospan-task-summary').click();
    await settle();
    const detailWrap = container.querySelector('.cospan-task-detail');
    const queryVp = container.querySelector('.cospan-qa-viewport[data-kind="query"]');
    const replyVp = container.querySelector('.cospan-qa-viewport[data-kind="reply"]');
    const expandBars = container.querySelectorAll('.cospan-expand-bar');
    expandBars[0].click();
    expandBars[1].click();

    assert.equal(queryVp.dataset.state, 'expanded');
    assert.equal(replyVp.dataset.state, 'expanded');
    queryVp.scrollTop = 180;
    replyVp.scrollTop = 95;
    const queryBody = queryVp.firstElementChild;

    // Poll #1: identical payload must not oscillate detailLoading or rewrite viewports
    await board.refresh();
    await settle();
    assert.equal(container.querySelector('.cospan-task-detail'), detailWrap);
    assert.equal(container.querySelector('.cospan-qa-viewport[data-kind="query"]'), queryVp);
    assert.equal(queryVp.scrollTop, 180);
    assert.equal(replyVp.scrollTop, 95);
    assert.equal(queryVp.firstElementChild, queryBody);

    // Poll #2: new tool activity + touched file + streamed reply text keep DOM & scrollTop
    liveJob = {
      ...liveJob,
      recent_activities: [
        { tool: 'read_file', detail: 'a.ts' },
        { tool: 'edit_file', detail: 'b.ts' },
      ],
      touched_files: ['/tmp/a.ts', '/tmp/b.ts'],
      latest_text: longReply2,
    };
    await board.refresh();
    await settle();
    assert.equal(container.querySelector('.cospan-task-detail'), detailWrap);
    assert.equal(container.querySelector('.cospan-qa-viewport[data-kind="query"]'), queryVp);
    assert.equal(container.querySelector('.cospan-qa-viewport[data-kind="reply"]'), replyVp);
    assert.equal(queryVp.scrollTop, 180);
    assert.equal(replyVp.scrollTop, 95);
    assert.equal(queryVp.firstElementChild, queryBody);
    // Touched files stay one collapsed line until asked for, then list relative paths.
    assert.match(container.querySelector('.cospan-files-label').textContent, /2/);
    assert.equal(container.querySelectorAll('.cospan-file-row').length, 0);
    container.querySelector('.cospan-files-toggle').click();
    assert.equal(container.querySelectorAll('.cospan-file-row').length, 2);

    // Language toggle + copy click read latest text and preserve viewport scrollTop
    container.querySelector('.cospan-lang-btn').click();
    assert.equal(queryVp.scrollTop, 180);
    assert.equal(replyVp.scrollTop, 95);
    const replyCard = container.querySelector('.cospan-qa-card[data-kind="reply"]');
    // The card header only carries "copy"; expanding lives in the bar under the text.
    replyCard.querySelectorAll('.cospan-link-btn')[0].click();
    await settle();
    assert.equal(copied.at(-1), longReply2);
    assert.equal(queryVp.scrollTop, 180);
    assert.equal(replyVp.scrollTop, 95);

    // Collapsing query resets its scrollTop so the collapsed preview shows the top
    expandBars[0].click();
    assert.equal(queryVp.dataset.state, 'collapsed');
    assert.equal(queryVp.scrollTop, 0);
    assert.equal(replyVp.scrollTop, 95);

    // Transitioning to terminal hides cancel button without tearing down the detail drawer
    liveJob = { ...liveJob, status: 'done', finished_at: '2026-01-01T00:05:00Z' };
    await board.refresh();
    await settle();
    assert.equal(container.querySelector('.cospan-task-detail'), detailWrap);
    assert.equal(container.querySelector('.cospan-cancel-btn').hidden, true);
    assert.equal(replyVp.scrollTop, 95);

    board.destroy();
  });
});

test('CospanBoard keeps scroll on reorder and settles queued/failed detail fetches', async () => {
  await withBoardDom(async ({ CospanBoard, setHidden, container }) => {
    const longPrompt = Array.from({ length: 10 }, (_, i) => `Line ${i + 1} prompt`).join('\n');
    const longReply = Array.from({ length: 10 }, (_, i) => `- Line ${i + 1} reply`).join('\n');
    let jobs = [
      { id: 'j-top', target: 'agy', status: 'running', caller_match: true },
      { id: 'j-bot', target: 'codex', status: 'running', caller_match: true },
    ];
    const resolvers = new Map();
    const board = CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: () => ({ workspaceLabel: '/ws', sessionId: 's1' }),
      ...jobListing(() => jobs),
      fetchDetail: (id) =>
        new Promise((resolve, reject) => {
          if (!resolvers.has(id)) resolvers.set(id, []);
          resolvers.get(id).push({ resolve, reject });
        }),
    });
    await settle();

    // Expand bottom card, load detail, expand both viewports, and scroll them down
    container.querySelectorAll('.cospan-task-summary')[1].click();
    resolvers
      .get('j-bot')
      .shift()
      .resolve({
        ok: true,
        prompt: longPrompt,
        progress: { latest_text: longReply },
      });
    await settle();
    const botCard = container.querySelectorAll('.cospan-task-card')[1];
    const qVp = botCard.querySelector('.cospan-qa-viewport[data-kind="query"]');
    const rVp = botCard.querySelector('.cospan-qa-viewport[data-kind="reply"]');
    botCard.querySelectorAll('.cospan-expand-bar').forEach((b) => b.click());
    qVp.scrollTop = 140;
    rVp.scrollTop = 85;

    // Reorder: j-bot moves above j-top (insertBefore resets descendants unless restored)
    jobs = [
      { id: 'j-bot', target: 'codex', status: 'running', caller_match: true },
      { id: 'j-top', target: 'agy', status: 'done', caller_match: true },
    ];
    await board.refresh();
    assert.equal(qVp.scrollTop, 140);
    assert.equal(rVp.scrollTop, 85);

    // While j-bot detail fetch is in flight, j-bot finishes AND sidebar hides: 0 hidden fetches
    jobs = [
      { id: 'j-bot', target: 'codex', status: 'done', caller_match: true },
      { id: 'j-top', target: 'agy', status: 'done', caller_match: true },
    ];
    await board.refresh();
    assert.equal(resolvers.get('j-bot').length, 1);
    setHidden(true);
    resolvers
      .get('j-bot')
      .shift()
      .resolve({
        ok: true,
        prompt: longPrompt,
        progress: { latest_text: '' },
      });
    await settle();
    assert.equal(resolvers.get('j-bot').length, 0);

    // Reopening sidebar drains the queued terminal fetch; failure clears loadingDetail
    setHidden(false);
    await settle();
    assert.equal(resolvers.get('j-bot').length, 1);
    container.querySelector('.cospan-lang-btn').click();
    assert.match(rVp.textContent, /Loading record|正在读取记录/);
    resolvers.get('j-bot').shift().reject(new Error('network blip'));
    await settle();
    assert.doesNotMatch(rVp.textContent, /Loading record|正在读取记录/);

    board.destroy();
  });
});

test('Flow Page surfaces cancel errors, skips placeholder fetches, and deletes jobs', async () => {
  await withBoardDom(async ({ CospanBoard, container }) => {
    let jobs = flowJobs();
    const canceled = [];
    const detailCalls = [];
    const deleted = [];
    const board = CospanBoard.mount(container, {
      host: 'agy',
      getInitialState: () => ({ workspaceLabel: '/ws', sessionId: 's1' }),
      ...jobListing(() => jobs, '/flow'),
      fetchDetail: async (id, repo) => {
        detailCalls.push([id, repo]);
        return { ok: true, prompt: `prompt ${id}`, result_text: `result ${id}` };
      },
      cancelJob: async (id, repo) => {
        canceled.push([id, repo]);
        return { ok: false, message: 'Descendant refused SIGTERM' };
      },
      deleteJob: async (id, repo) => {
        deleted.push([id, repo]);
        jobs = jobs.filter((j) => j.id !== id && j.flow_id !== id);
        return { ok: true, job_id: id };
      },
    });
    await settle();

    // 1. Open running flow page -> 2-step stop failure stays visible on Flow Page error banner
    board.openFlow('flow-run-1');
    await settle();
    container.querySelector('.fp-job .fp-row').click();
    await settle();
    assert.deepEqual(detailCalls.at(-1), ['codex-step-1', '/flow']);
    const stopBtn = container.querySelector('.fp-stop');
    stopBtn.click(); // arm confirm
    container.querySelector('.fp-stop').click(); // confirm stop
    await settle();
    const pageErr = container.querySelector('.fp-error');
    assert.deepEqual(canceled, [['flow-run-1', '/flow']]);
    assert.deepEqual(detailCalls[0], ['flow-run-1', '/flow']);
    assert.equal(pageErr.hidden, false);
    assert.match(pageErr.textContent, /Descendant refused SIGTERM/);

    // 2. Finish flow -> delete flow via 2-step confirm closes page and removes flow + child
    jobs = jobs.map((j) =>
      j.id === 'flow-run-1' || j.flow_id === 'flow-run-1' ? { ...j, status: 'done' } : j
    );
    await board.refresh();
    await settle();
    container.querySelector('.fp-stop').click(); // arm delete confirm
    container.querySelector('.fp-stop').click(); // confirm delete
    await settle();
    assert.deepEqual(deleted, [['flow-run-1', '/flow']]);
    assert.equal(container.querySelector('.cospan-board').dataset.view, 'list');

    // 3. Standalone finished job deletes via 2-step confirm button in expanded detail footer
    const jobCard = container.querySelector('.cospan-task-card[data-kind="job"]');
    jobCard.querySelector('.cospan-task-summary').click();
    await settle();
    const delBtn = container.querySelector('.cospan-delete-btn');
    assert.equal(delBtn.hidden, false);
    delBtn.click(); // arm confirm
    delBtn.click(); // confirm delete
    await settle();
    assert.deepEqual(deleted, [
      ['flow-run-1', '/flow'],
      ['solo-done-1', '/solo'],
    ]);

    // 4. Placeholder flow page skips /api/job fetches on refresh polls
    board.setScope('all');
    await settle();
    board.openFlow('flow-missing-9');
    await settle();
    const callsBefore = detailCalls.filter(([id]) => id === 'flow-missing-9').length;
    await board.refresh();
    await settle();
    const callsAfter = detailCalls.filter(([id]) => id === 'flow-missing-9').length;
    assert.equal(callsBefore, 0);
    assert.equal(callsAfter, callsBefore);
    const oldCount = deleted.length;
    container.querySelector('.fp-stop').click();
    assert.equal(deleted.length, oldCount);
    container.querySelector('.fp-stop').click();
    await settle();
    assert.deepEqual(deleted.at(-1), ['flow-missing-9', '/flow']);
    assert.equal(container.querySelector('.cospan-board').dataset.view, 'list');

    board.destroy();
  });
});

test('All pins roots and hydrates only expanded repo pages', async () => {
  await withBoardDom(async ({ CospanBoard, container, timeouts }) => {
    const { pinned, fresh, live, idle, reads, board, section, toggle, cards, delays, payload } =
      await mountPagedRepos(CospanBoard, container);
    assert.deepEqual(
      [...container.querySelectorAll('.cospan-repo')].map((n) => n.dataset.repo),
      [pinned, fresh, live, '/tmp/archive', idle]
    );
    assert.equal(container.querySelector('.cospan-repo-divider').nextElementSibling, section(live));
    assert.equal(toggle(fresh).getAttribute('aria-expanded'), 'true');
    assert.equal(
      section(fresh).querySelector('.cospan-repo-hint').textContent,
      'No tasks in this repo yet'
    );
    assert.equal(toggle(idle).getAttribute('aria-expanded'), 'false');
    assert.equal(cards(idle).length, 0);
    assert.deepEqual(reads, [
      ['all', pinned, 5],
      ['all', live, 8],
    ]);
    assert.equal(cards(pinned).length, 5);
    assert.equal(cards(live).length, 10);
    const tabs = container.querySelectorAll('.cospan-segmented [role="tab"]');
    assert.equal(tabs.length, 2);
    assert.equal(tabs[1].textContent, 'All');
    assert.equal(tabs[1].querySelector('.cospan-running-dot').hidden, false);
    const header = toggle(live),
      spinner = header.querySelector('.cospan-spinner');
    const card = cards(live)[0],
      taskSpinner = card.querySelector('.cospan-spinner');
    assert.ok(spinner && taskSpinner);
    const scroller = container.querySelector('.cospan-scroll');
    scroller.scrollTop = 214;
    header.focus();
    await board.refresh();
    assert.equal(scroller.scrollTop, 214);
    assert.equal(container.ownerDocument.activeElement, header);
    assert.equal(toggle(live).querySelector('.cospan-spinner'), spinner);
    assert.equal(cards(live)[0].querySelector('.cospan-spinner'), taskSpinner);
    assert.equal(cards(live)[0], card);
    assert.equal(reads.filter(([, root]) => root === idle).length, 0);

    const delay = deferred();
    delays.set(idle, delay);
    toggle(idle).click();
    assert.equal(toggle(idle).getAttribute('aria-expanded'), 'false');
    const slow = [...timeouts.values()].find((t) => t.ms === 300);
    slow.cb();
    assert.equal(toggle(idle).getAttribute('aria-busy'), 'true');
    assert.equal(cards(idle).length, 0);
    delay.resolve(payload(idle, 8));
    delays.delete(idle);
    await settle();
    assert.equal(toggle(idle).getAttribute('aria-expanded'), 'true');
    assert.equal(cards(idle).length, 8);
    const first = cards(idle)[0];
    const pager = () => [...section(idle).querySelectorAll('.cospan-repo-page')];
    assert.equal(pager()[0].textContent, 'Show 10 more (13 remaining)');
    pager()[0].click();
    await settle();
    assert.equal(cards(idle).length, 18);
    assert.equal(cards(idle)[0], first);
    assert.deepEqual(
      pager().map((b) => b.textContent),
      ['Show 10 more (3 remaining)', 'Show less']
    );
    pager()[1].click();
    await settle();
    assert.equal(cards(idle).length, 8);
    pager()[0].click();
    await settle();
    toggle(idle).click();
    assert.equal(cards(idle).length, 0);
    const n = reads.length;
    await board.refresh();
    assert.equal(
      reads.slice(n).some(([, repo]) => repo === idle),
      false
    );
    toggle(idle).click();
    await settle();
    assert.equal(cards(idle).length, 8);
    assert.deepEqual(reads.at(-1), ['all', idle, 8]);
    board.destroy();
  });
});

test('Session spans roots and preserves kind and scope selection', async () => {
  await withBoardDom(async ({ CospanBoard, container, window }) => {
    const jobs = [
      { id: 'flow', target: 'flow', workspace_root: '/a', caller_match: true },
      { id: 'child', target: 'codex', flow_id: 'flow', workspace_root: '/a' },
      { id: 'solo', target: 'agy', workspace_root: 'C:\\b', caller_match: true },
    ];
    let count = 2;
    const calls = [];
    const repos = [
      repoInfo('/a', 1, { pinned: true }),
      repoInfo('C:\\b', 1, { running: 1, pinned: true }),
      repoInfo('/elsewhere', 1),
    ];
    const board = CospanBoard.mount(container, {
      getInitialState: () => ({ sessionId: 's' }),
      fetchRepos: async () => ({ repos, session_count: count }),
      fetchBoard: async ({ scope, repo }) => {
        calls.push(scope);
        return { jobs: scope === 'session' ? jobs : jobs.filter((j) => j.workspace_root === repo) };
      },
    });
    await settle();
    assert.deepEqual(calls, ['session']);
    const scopes = container.querySelectorAll('.cospan-seg-btn');
    const kinds = container.querySelectorAll('.cospan-kind-btn');
    assert.equal(scopes[0].getAttribute('aria-selected'), 'true');
    assert.equal(scopes[0].textContent, 'Session2');
    const roots = container.querySelector('.cospan-session-roots');
    assert.equal(roots.textContent, 'a (+1)');
    assert.equal(roots.title, '/a\nC:\\b');
    assert.equal(roots.hidden, false);
    assert.equal(container.querySelector('.cospan-repo'), null);
    assert.deepEqual(
      [...container.querySelectorAll('.cospan-repo-pill')].map((n) => n.textContent).sort(),
      ['a', 'b']
    );
    kinds[1].click();
    assert.equal(container.querySelectorAll('.cospan-task-card').length, 1);
    scopes[0].dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    );
    await settle();
    assert.equal(roots.hidden, true);
    assert.equal(scopes[1].getAttribute('aria-selected'), 'true');
    assert.equal(container.querySelectorAll('.cospan-task-card').length, 1);
    assert.equal(container.querySelector('.cospan-repo-pill').hidden, true);
    kinds[2].click();
    assert.equal(container.querySelector('.cospan-task-card').dataset.kind, 'job');
    assert.equal(container.querySelectorAll('.cospan-task-card').length, 1);
    container.querySelector('.cospan-lang-btn').click();
    assert.equal(scopes[1].textContent, '全部');
    assert.equal(kinds[1].textContent, '流程');
    assert.equal(container.querySelector('.cospan-repo-divider').textContent, '其他仓库');
    await board.refresh();
    assert.equal(scopes[1].getAttribute('aria-selected'), 'true');
    repos.splice(1);
    jobs.pop();
    count = 1;
    scopes[0].click();
    kinds[0].click();
    await settle();
    assert.equal(roots.hidden, true);
    assert.equal(container.querySelector('.cospan-repo-pill').hidden, true);
    board.destroy();
  });
});

test('Context changes discard pending index, repo, session and detail responses', async () => {
  await withBoardDom(async ({ CospanBoard, container }) => {
    const { board, pending, old, switchContext } = mountSwitchingBoard(CospanBoard, container);
    for (const stage of ['repo', 'session', 'detail', 'new']) {
      await switchContext(stage);
      if (stage === 'detail') container.querySelector('.cospan-task-summary').click();
    }
    pending.detail.resolve({ ok: true, prompt: 'Old private prompt' });
    pending.session.resolve({ jobs: [old] });
    pending.repo.resolve({ jobs: [old] });
    pending.index.resolve({ repos: [repoInfo('/stale', 2, { pinned: true })], session_count: 0 });
    await settle();
    assert.equal(container.querySelector('.cospan-task-title').textContent, 'New job');
    assert.equal(container.querySelector('.cospan-task-detail'), null);
    assert.doesNotMatch(container.textContent, /Old private prompt|stale/);
    assert.equal(container.querySelector('.cospan-repo'), null);
    board.destroy();
  });
});

test('Collapsing a repo discards open drawers, queued details and late opens', async () => {
  await withBoardDom(async ({ CospanBoard, container }) => {
    const jobs = [{ ...history('/apps', 1)[0], status: 'running' }];
    const reads = [],
      details = [];
    const board = CospanBoard.mount(container, {
      fetchRepos: async () => ({ repos: [repoInfo('/apps', 1, { running: 1 })], session_count: 0 }),
      fetchBoard: async (options) => {
        reads.push(options);
        return { jobs };
      },
      fetchDetail: () => {
        const request = deferred();
        details.push(request);
        return request.promise;
      },
    });
    await settle();
    const toggle = container.querySelector('.cospan-repo-toggle');
    const clickCard = () => container.querySelector('.cospan-task-summary').click();
    const drawer = () => container.querySelector('.cospan-task-detail');
    clickCard();
    details[0].resolve({ ok: true, prompt: 'Initial prompt' });
    await settle();
    assert.match(drawer().textContent, /Initial prompt/);
    await board.refresh(); // A running detail is in flight.
    await board.refresh(); // Another detail refresh is queued.
    toggle.click();
    assert.equal(drawer(), null);
    const count = reads.length;
    await board.refresh();
    assert.equal(reads.length, count);
    toggle.click();
    await settle();
    assert.equal(drawer(), null);
    clickCard();
    assert.equal(details.length, 3);
    toggle.click(); // An initial detail open is now in flight too.
    toggle.click();
    await settle();
    details[1].resolve({ ok: true, prompt: 'Stale poll' });
    details[2].resolve({ ok: true, prompt: 'Stale open' });
    await settle();
    assert.equal(details.length, 3);
    assert.equal(drawer(), null);
    clickCard();
    assert.equal(drawer(), null);
    details[3].resolve({ ok: true, prompt: 'Fresh prompt' });
    await settle();
    assert.match(drawer().textContent, /Fresh prompt/);
    board.destroy();
  });
});

test('Only the viewed repo retains the focused flow family beyond the page cut', async () => {
  await withBoardDom(async ({ CospanBoard, container }) => {
    const { board, calls, flow, startLastPoll, finishLastPoll } = await mountCutoffBoard(
      CospanBoard,
      container
    );
    const poll = startLastPoll();
    await settle();
    board.openFlow(flow.id);
    finishLastPoll();
    await poll;
    await settle();
    assert.equal(container.querySelector('.cospan-board').dataset.view, 'page');
    assert.equal(container.querySelectorAll('.fp-job').length, 1);
    await board.refresh();
    assert.equal(container.querySelector('.cospan-board').dataset.view, 'page');
    assert.ok(calls.some((c) => c.repo === '/flow' && c.focusId === flow.id));
    assert.ok(calls.filter((c) => c.repo !== '/flow').every((c) => !('focusId' in c)));
    container.querySelector('.fp-back').click();
    await board.refresh();
    assert.ok(!('focusId' in calls.at(-1)));
    board.destroy();
  });
});

test('State-machine transitions and DOM patcher preserve UI invariants', async () => {
  await withBoardDom(async ({ CospanBoard, container, window }) => {
    const box = container.ownerDocument.createElement('div');
    const FV = window.CospanFlowView;
    FV.patch(box, [FV.h('span', { key: 'x' }, 'plain')]);
    assert.equal(box.firstElementChild.textContent, 'plain');
    FV.patch(box, [FV.h('span', { key: 'x', html: '<b>rich</b>' })]);
    assert.equal(box.firstElementChild.innerHTML, '<b>rich</b>');
    FV.patch(box, [FV.h('span', { key: 'x' }, 'plain')]);
    assert.equal(box.firstElementChild.textContent, 'plain');
    await runBoardStateMachineSuite(assert, CospanBoard, container);
    window.localStorage.clear();
    await assertLegacyKindFallback(assert, CospanBoard, container);
  });
});

test('Continue and trace carry the owning root in copies and drafts', async () => {
  const posix = "/tmp/O'Brien $west";
  const win = "C:\\Work\\O'Brien & [east]";
  const commands = [
    'cospan continue --id solo-done-1 --prompt "..."',
    'cospan flow trace flow-run-1 --markdown',
  ];
  assert.deepEqual((await collectActionTexts('/home/repo')).copied, commands);
  assert.deepEqual(
    (await collectActionTexts(posix)).copied,
    commands.map((command) => `cd '/tmp/O'\\''Brien $west' && ${command}`)
  );
  assert.deepEqual(
    (await collectActionTexts(win)).copied,
    commands.map(
      (command) => `Set-Location -LiteralPath 'C:\\Work\\O''Brien & [east]'; if ($?) { ${command} }`
    )
  );
  const kiro = await collectActionTexts('/home/repo', true, { target: 'kiro', shared_skill: true });
  assert.equal(kiro.drafts[0], '/cospan-delegate kiro Continue task solo-done-1: ');
  for (const root of [posix, win]) {
    const { drafts, copied } = await collectActionTexts(root, true);
    assert.deepEqual(drafts, [
      `/cospan-claude Continue task solo-done-1 in workspace ${JSON.stringify(root)}: `,
      `/cospan-flow Inspect trace for flow-run-1 in workspace ${JSON.stringify(root)} `,
    ]);
    assert.deepEqual(copied, drafts);
  }
});
