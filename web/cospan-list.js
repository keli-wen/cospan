/* global CospanUI, CospanFlowView */
{
  const FV = CospanFlowView;
  const hv = CospanFlowView.h;
  const { kindOf, repoCounts } = CospanUI.format;
  CospanUI.List = class {
    constructor(board) {
      this.board = board;
    }

    emptyStateV() {
      const { state, t } = this.board;

      const tr = t();
      const inSession = state.scope === 'session';
      if (!state.indexReady || (inSession && !state.sessionBoard)) return [];
      let title = inSession ? tr.emptySessionTitle : tr.emptyWorkspaceTitle;
      let sub = inSession ? '' : tr.emptyWorkspaceSub;
      let button = null;
      if (state.notice) {
        title = tr.waitingSessionTitle;
        sub = state.notice;
      } else if (state.groups.top.length) {
        title = tr.emptyKindTitle(state.kind);
        sub = tr.emptyKindSub;
        button = hv(
          'button',
          {
            class: 'cospan-action-btn',
            attrs: { type: 'button' },
            onclick: () => this.board.header.applyKindSelection('all'),
          },
          tr.showAllKinds(state.groups.top.length)
        );
      } else if (inSession && state.pages.size) {
        button = hv(
          'button',
          {
            class: 'cospan-action-btn',
            attrs: { type: 'button' },
            onclick: () => this.board.header.applyScopeSelection('all'),
          },
          tr.showAllRepos
        );
      }
      return [
        hv(
          'div',
          { key: 'empty', class: 'cospan-empty-state' },
          hv('div', { class: 'cospan-empty-title' }, title),
          sub && hv('div', { class: 'cospan-empty-sub' }, sub),
          button
        ),
      ];
    }

    cardNodes(jobs, visible) {
      const { state, cardRecords } = this.board;

      const nodes = [];
      for (const job of jobs) {
        if (state.kind !== 'all' && kindOf(job) !== state.kind) continue;
        visible.add(job.id);
        let rec = cardRecords.get(job.id);
        if (!rec) {
          rec = this.board.cards.createCardRecord(job.id);
          cardRecords.set(job.id, rec);
        }
        this.board.cards.updateCardRecord(rec, job);
        nodes.push(hv('article', { node: rec.card }));
      }
      return nodes;
    }

    repoV(page, visible) {
      const { state, t } = this.board;

      const tr = t();
      const { workspace_root: repo, label } = page.info;
      const { running, total } = repoCounts(page.info, state.kind);
      const open = page.wanted && Boolean(page.board);
      const kindSynced = page.kind === state.kind;
      const header = hv(
        'button',
        {
          key: 'toggle',
          class: 'cospan-repo-toggle',
          attrs: {
            type: 'button',
            title: repo,
            'aria-label': [label, running && tr.runningCount(running), tr.totalCount(total)]
              .filter(Boolean)
              .join(', '),
            'aria-expanded': String(open),
            'aria-controls': page.id,
            'aria-busy': page.waiting || (page.request && !kindSynced) ? 'true' : null,
          },
          onclick: () => this.board.poll.toggleRepo(page),
        },
        this.board.timeline.chevV(open, 'right'),
        hv('span', { key: 'name', class: 'cospan-repo-name' }, label),
        running
          ? hv(
              'span',
              {
                key: 'running',
                class: 'cospan-repo-running',
              },
              this.board.timeline.statusV('running', 12),
              hv('span', null, running)
            )
          : null,
        hv(
          'span',
          {
            key: 'total',
            class: 'cospan-repo-total',
          },
          total
        )
      );
      const body = [];
      if (open) {
        const remaining = kindSynced ? page.board.remaining || 0 : 0;
        body.push(...this.cardNodes(page.groups.top, visible));
        if (!body.length && (kindSynced || !total)) {
          body.push(
            hv(
              'div',
              { key: 'hint', class: 'cospan-repo-hint' },
              state.kind === 'all' || !page.info.total
                ? tr.emptyRepo
                : remaining > 0
                  ? tr.emptyPageKind(state.kind)
                  : tr.emptyKindTitle(state.kind)
            )
          );
        }
        const pager = (key, label, extra) =>
          hv(
            'button',
            {
              key,
              class: 'cospan-repo-page',
              attrs: { type: 'button' },
              onclick: () => void this.board.poll.loadRepo(page, true, extra),
            },
            label
          );
        if (remaining || page.extra) {
          body.push(
            hv(
              'div',
              { key: 'pager', class: 'cospan-repo-pager' },
              remaining > 0 ? pager('more', tr.showMore(remaining), page.extra + 10) : null,
              page.extra > 0 ? pager('less', tr.showLess, 0) : null
            )
          );
        }
      }
      return hv(
        'section',
        { key: 'repo:' + repo, class: 'cospan-repo', data: { repo } },
        header,
        hv(
          'div',
          { key: 'body', class: 'cospan-repo-body', attrs: { id: page.id, hidden: !open } },
          body
        )
      );
    }

    tempGroupV(tempPages, visible) {
      const { boardId, state, t } = this.board;

      const tempOpen = state.tempExpanded;
      const bodyId = boardId + '-temp-repos';
      return hv(
        'div',
        { key: 'temp-group', class: 'cospan-temp-group' },
        hv(
          'button',
          {
            key: 'temp-toggle',
            class: 'cospan-temp-toggle',
            attrs: {
              type: 'button',
              'aria-expanded': String(tempOpen),
              'aria-controls': bodyId,
            },
            onclick: () => {
              state.tempExpanded = !state.tempExpanded;
              if (!state.tempExpanded) {
                for (const p of state.pages.values()) {
                  if (p.info.temporary) {
                    p.manual = null;
                    this.board.poll.collapseRepo(p);
                  }
                }
              }
              this.renderAll();
            },
          },
          this.board.timeline.chevV(tempOpen, 'right'),
          hv('span', { key: 'label', class: 'cospan-temp-label' }, t().tempRepos(tempPages.length))
        ),
        hv(
          'div',
          { key: 'temp-body', class: 'cospan-temp-body', attrs: { id: bodyId, hidden: !tempOpen } },
          tempOpen ? tempPages.map((p) => this.repoV(p, visible)) : []
        )
      );
    }

    repoNodes(pages, visible) {
      const { state, t } = this.board;
      const nodes = [];
      const pinnedPages = [];
      const otherPages = [];
      const tempPages = [];
      for (const page of pages) {
        if (page.info.pinned) pinnedPages.push(page);
        else if (
          page.info.temporary &&
          (state.tempExpanded || !this.board.poll.isReadingPage(page))
        )
          tempPages.push(page);
        else otherPages.push(page);
      }
      for (const page of pinnedPages) nodes.push(this.repoV(page, visible));
      if (otherPages.length) {
        nodes.push(hv('div', { key: 'divider', class: 'cospan-repo-divider' }, t().otherRepos));
        for (const page of otherPages) nodes.push(this.repoV(page, visible));
      }
      if (tempPages.length) nodes.push(this.tempGroupV(tempPages, visible));

      return nodes;
    }

    renderAll() {
      const { state, cardRecords } = this.board;

      const pages = [...state.pages.values()];
      const inSession = state.scope === 'session';
      const open = inSession ? [] : pages.filter((p) => p.wanted && p.board);
      state.jobs = inSession ? state.sessionBoard?.jobs || [] : open.flatMap((p) => p.board.jobs);
      state.groups = FV.groupBoardJobs(state.jobs);
      state.showRepoPills =
        inSession && new Set(state.jobs.map((j) => j.workspace_root).filter(Boolean)).size > 1;
      this.board.header.renderHeaderAndCaps();
      const visible = new Set();
      const nodes = inSession
        ? this.cardNodes(state.groups.top, visible)
        : this.repoNodes(pages, visible);
      // When a live repo moves up, preserve the nested readers even on browsers
      // that reset scroll offsets when insertBefore reparents their section.
      const offsets = [];
      for (const [id, rec] of cardRecords) {
        if (!visible.has(id)) cardRecords.delete(id);
        else if (rec.detail) {
          for (const { viewport } of [rec.detail.queryCard, rec.detail.replyCard]) {
            if (viewport.scrollTop) offsets.push([viewport, viewport.scrollTop]);
          }
        }
      }
      const focus = document.activeElement;
      FV.patch(this.board.header.listEl, nodes.length ? nodes : this.emptyStateV());
      for (const [node, top] of offsets) if (node.scrollTop !== top) node.scrollTop = top;
      if (focus && this.board.header.listEl.contains(focus) && focus !== document.activeElement)
        focus.focus({ preventScroll: true });
      if (state.view) this.board.page.renderPage();
    }
  };
}
