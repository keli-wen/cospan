/* global CospanUI, CospanFlowView */
{
  const FV = CospanFlowView;
  const { setText } = CospanUI.dom;
  const { formatClockDuration, repoCounts } = CospanUI.format;
  const RUNNING_POLL_MS = 2000;
  const IDLE_POLL_MS = 8000;
  const TICK_MS = 1000;
  const { OPEN_WAIT_MS } = CospanUI;
  CospanUI.Poll = class {
    constructor(board) {
      this.board = board;
    }

    isReadingPage(page) {
      const { state } = this.board;

      return Boolean(page.groups?.top.some((j) => j.id === state.view || state.expanded.has(j.id)));
    }

    isVisible() {
      const { container, state } = this.board;

      if (state.destroyed || !state.intersecting) return false;
      if (typeof document !== 'undefined' && document.hidden) return false;
      if ('isConnected' in container && !container.isConnected) return false;
      if (
        typeof container.getClientRects === 'function' &&
        container.getClientRects().length === 0
      ) {
        return false;
      }
      return true;
    }

    stopTimers() {
      const { state } = this.board;

      if (state.pollTimer) {
        clearTimeout(state.pollTimer);
        state.pollTimer = null;
      }
      if (state.tickTimer) {
        clearInterval(state.tickTimer);
        state.tickTimer = null;
      }
    }

    scheduleNextPoll() {
      const { state, root } = this.board;

      if (state.pollTimer) {
        clearTimeout(state.pollTimer);
        state.pollTimer = null;
      }
      if (!this.isVisible()) {
        this.stopTimers();
        return;
      }
      const hasRunning = state.running > 0;
      state.pollTimer = setTimeout(
        () => {
          state.pollTimer = null;
          void this.refresh();
        },
        hasRunning ? RUNNING_POLL_MS : IDLE_POLL_MS
      );

      if (hasRunning && !state.tickTimer) {
        state.tickTimer = setInterval(() => {
          const nodes = root.querySelectorAll('[data-running-start]');
          for (const node of nodes) {
            const started = Date.parse(node.dataset.runningStart || '');
            if (Number.isFinite(started)) {
              setText(node, formatClockDuration(Date.now() - started));
            }
          }
        }, TICK_MS);
      } else if (!hasRunning && state.tickTimer) {
        clearInterval(state.tickTimer);
        state.tickTimer = null;
      }
    }

    refreshDetails(prevStatuses) {
      const { state, cardRecords } = this.board;

      const wanted = new Set([...state.expanded].filter((id) => cardRecords.has(id)));
      if (state.view) {
        wanted.add(state.view);
        for (const id of state.pageDetailIds) wanted.add(id);
      }
      for (const [id, prev] of prevStatuses) {
        if (wanted.has(id) || !state.details.has(id)) continue;
        const job = this.board.actions.findJob(id);
        if (job && prev?.started_at !== job.started_at) {
          state.details.delete(id);
          this.board.cards.renderCardById(id);
        }
      }
      for (const id of wanted) {
        const job = this.board.actions.findJob(id);
        if (!job || job.placeholder) {
          state.detailQueued.delete(id);
          continue;
        }
        const prev = prevStatuses.get(id) || {};
        if (
          !state.details.has(id) ||
          job.status === 'running' ||
          prev.status !== job.status ||
          prev.can_cancel !== job.can_cancel ||
          prev.started_at !== job.started_at ||
          state.detailQueued.has(id)
        ) {
          state.detailQueued.delete(id);
          void this.board.actions.loadDetail(id, true);
        }
      }
    }

    invalidateRequests() {
      const { detailInflight, opening, state } = this.board;

      this.board.generation++;
      state.inFlight = false;
      state.queuedRefresh = false;
      this.stopTimers();
      for (const page of state.pages.values()) {
        page.request = null;
        page.waiting = false;
      }
      opening.clear();
      detailInflight.clear();
      state.detailQueued.clear();
      state.canceling.clear();
      state.deleting.clear();
      this.board.actions.clearConfirm(state.stopConfirm);
      this.board.actions.clearConfirm(state.deleteConfirm);
    }

    setRepoBoard(page, board) {
      const { detailInflight, opening, state, flowDetailRecs } = this.board;

      // A retired page owns no drawers or outstanding reads. In particular, an
      // old response must not open a drawer again after a quick collapse/reopen.
      if (page.board && state.scope === 'all') {
        const keep = new Set(board?.jobs.map((j) => j.id));
        const removed = page.board.jobs.filter((job) => !keep.has(job.id));
        for (const { id } of removed) {
          state.expanded.delete(id);
          state.details.delete(id);
          detailInflight.delete(id);
          state.detailQueued.delete(id);
          state.pageExp.delete(id);
          flowDetailRecs.delete(id);
          state.expandedBlocks.delete(id + ':q');
          state.expandedBlocks.delete(id + ':r');
          state.expandedBlocks.delete('files:' + id);
          this.board.actions.clearConfirm(state.deleteConfirm, id);
          this.board.actions.clearConfirm(state.stopConfirm, id);
          for (const [key, intent] of opening) if (intent.jobId === id) opening.delete(key);
        }
      }
      page.board = board;
      page.groups = board ? FV.groupBoardJobs(board.jobs) : null;
    }

    collapseRepo(page) {
      page.wanted = false;
      page.request = null;
      page.waiting = false;
      page.kind = null;
      this.setRepoBoard(page, null);
      page.extra = 0;
    }

    toggleRepo(page) {
      page.manual = !(page.wanted && (page.board || page.request));
      if (!page.manual) {
        this.collapseRepo(page);
        this.board.list.renderAll();
      } else {
        page.wanted = true;
        void this.loadRepo(page, true);
      }
    }

    updateRepoIndex(index) {
      const { boardId, state } = this.board;

      state.sessionCount = index.session_count || 0;
      state.notice = index.notice || '';
      state.indexReady = true;
      const repos = index.repos;
      state.pinned = repos.filter((repo) => repo.pinned);
      if (state.pinned[0]?.workspace_root) state.workspace = state.pinned[0].workspace_root;
      state.running = repos.reduce((n, repo) => n + repo.running, 0);
      const next = new Map();
      for (const info of repos) {
        const page = state.pages.get(info.workspace_root) || {
          id: boardId + '-repo-' + ++this.board.repoSerial,
          extra: 0,
          manual: null,
        };
        page.info = info;
        page.initialLimit = info.pinned && !info.running && state.running ? 5 : 8;
        // Finish reading a flow or an open Q&A even if its last job just stopped.
        const reading = this.isReadingPage(page);
        if (info.temporary && !state.tempExpanded && !reading) {
          page.manual = null;
          page.wanted = false;
        } else {
          page.wanted = page.manual ?? Boolean(info.pinned || info.running || reading);
        }
        if (!page.wanted) this.collapseRepo(page);
        next.set(info.workspace_root, page);
      }
      for (const [repo, page] of state.pages) if (!next.has(repo)) this.collapseRepo(page);
      state.pages = next;
    }

    loadRepo(page, interactive = false, extra = page.request?.extra ?? page.extra) {
      const { adapter, isCurrent, state } = this.board;

      if (!page.wanted) return;
      const kind = state.kind;
      const counts = repoCounts(page.info, kind);
      if (!counts.total && !counts.running) {
        page.request = null;
        page.waiting = false;
        page.extra = 0;
        page.kind = kind;
        this.setRepoBoard(page, { jobs: [], remaining: 0 });
        if (interactive) this.board.list.renderAll();
        return;
      }
      const limit = page.initialLimit + extra;
      const focusId =
        state.view && page.groups?.top.some((job) => job.id === state.view) ? state.view : null;
      if (
        page.request?.limit === limit &&
        page.request.focusId === focusId &&
        page.request.kind === kind
      )
        return page.request.promise;
      const version = this.board.generation;
      const repo = page.info.workspace_root;
      const request = { limit, extra, focusId, kind };
      page.request = request;
      const current = () =>
        isCurrent(version) &&
        state.scope === 'all' &&
        state.pages.get(repo) === page &&
        page.request === request;
      // Keep the disclosure closed until its real rows arrive. Slow local reads
      // signal busy on the existing header, without adding a loading row.
      const timer =
        !page.board &&
        setTimeout(() => {
          if (current() && this.isVisible()) {
            page.waiting = true;
            this.board.list.renderAll();
          }
        }, OPEN_WAIT_MS);
      request.promise = (async () => {
        try {
          const options = { scope: 'all', repo, limit };
          if (kind !== 'all') options.kind = kind;
          if (focusId) options.focusId = focusId;
          const board = await adapter.fetchBoard(options);
          if (current()) {
            page.extra = extra;
            page.kind = kind;
            this.setRepoBoard(page, board);
          }
        } catch (err) {
          if (current()) this.board.actions.setError(err.message);
        } finally {
          clearTimeout(timer);
          if (current()) {
            page.waiting = false;
            page.request = null;
            if (interactive) this.board.list.renderAll();
          }
        }
      })();
      return request.promise;
    }

    applyIndex(index) {
      const { state } = this.board;
      state.error = '';
      state.errorCode = '';
      this.updateRepoIndex(index);
      const defaultScope = state.sessionCount ? 'session' : 'all';
      if (!state.userPinnedScope && !state.view && state.scope !== defaultScope) {
        this.invalidateRequests();
        state.scope = defaultScope;
        state.inFlight = true;
      }
    }

    reportError(stage, err) {
      const outdated = stage === 'repos' && err && err.code === 'SIDECAR_OUTDATED';
      this.board.actions.setError(
        (err && err.message) || String(err || ''),
        outdated ? 'SIDECAR_OUTDATED' : ''
      );
    }

    async refresh(refreshOpts) {
      const { adapter, isCurrent, state } = this.board;

      if (state.destroyed || !adapter) return;
      if (!refreshOpts?.force && !this.isVisible()) {
        this.stopTimers();
        return;
      }
      if (state.inFlight) {
        state.queuedRefresh = true;
        return;
      }
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
      state.inFlight = true;
      let version = this.board.generation;
      const prevStatuses = new Map(state.jobs.map((j) => [j.id, j]));
      let stage = 'repos';
      try {
        const index = await adapter.fetchRepos();
        stage = 'board';
        if (!isCurrent(version) || !this.isVisible()) return;
        this.applyIndex(index);
        version = this.board.generation;
        this.board.list.renderAll();
        if (state.scope === 'session') {
          const board = await adapter.fetchBoard({ scope: 'session' });
          if (!isCurrent(version)) return;
          state.sessionBoard = board;
          state.workspace = board.workspace || state.workspace;
          state.notice = board.notice || state.notice;
        } else {
          await Promise.all([...state.pages.values()].map((page) => this.loadRepo(page)));
        }
        if (!isCurrent(version)) return;
        this.board.list.renderAll();
        if (this.isVisible()) this.refreshDetails(prevStatuses);
      } catch (err) {
        if (isCurrent(version)) {
          this.reportError(stage, err);
        }
      } finally {
        if (isCurrent(version)) {
          state.inFlight = false;
          if (state.queuedRefresh && this.isVisible()) {
            state.queuedRefresh = false;
            void this.refresh();
          } else {
            state.queuedRefresh = false;
            this.scheduleNextPoll();
          }
        }
      }
    }

    async handleManualRefresh() {
      const { state } = this.board;

      if (state.destroyed || state.manualRefreshing) return;
      state.manualRefreshing = true;
      this.board.header.renderHeaderAndCaps();
      const minSpin = new Promise((resolve) => setTimeout(resolve, 560));
      try {
        await Promise.all([this.refresh({ force: true }), minSpin]);
      } finally {
        if (!state.destroyed) {
          state.manualRefreshing = false;
          this.board.header.renderHeaderAndCaps();
        }
      }
    }

    onVisibilityChange() {
      const { state } = this.board;

      if (state.destroyed) return;
      if (!this.isVisible()) {
        this.stopTimers();
      } else if (!state.pollTimer && !state.inFlight) {
        void this.refresh();
      }
    }
  };
}
