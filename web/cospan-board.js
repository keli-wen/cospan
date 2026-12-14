'use strict';
/* global CospanUI, CospanFlowView */
const CospanBoard = {};
{
  const { el } = CospanUI.dom;
  const { I18N, readPreferences } = CospanUI.preferences;
  let mountId = 0;

  function createState(initial) {
    return {
      ...readPreferences(),
      destroyed: false,
      scope: 'all',
      userPinnedScope: false,
      pages: new Map(),
      pinned: [],
      indexReady: false,
      sessionCount: 0,
      sessionBoard: null,
      running: 0,
      tempExpanded: false,
      showRepoPills: false,
      intersecting: true,
      workspace: initial.workspaceLabel || '',
      callerSessionId: initial.sessionId || null,
      jobs: [],
      groups: { top: [], kidsByFlow: new Map() },
      notice: '',
      error: '',
      errorCode: '',
      manualRefreshing: false,
      inFlight: false,
      queuedRefresh: false,
      expanded: new Set(),
      expandedBlocks: new Set(),
      details: new Map(),
      detailQueued: new Set(),
      canceling: new Set(),
      deleting: new Set(),
      copiedKeys: new Set(),
      pollTimer: null,
      tickTimer: null,
      // flow page
      view: null,
      listScroll: 0,
      entered: new Set(),
      pageExp: new Map(),
      attemptSel: new Map(),
      stopConfirm: new Map(),
      deleteConfirm: new Map(),
      pageDetailIds: new Set(),
      reveal: null,
    };
  }

  function mount(container, adapter) {
    if (!container) throw new Error('CospanBoard.mount requires a container element');
    const host = adapter && adapter.host === 'dsh' ? 'dsh' : 'agy';
    const initial = (adapter && adapter.getInitialState && adapter.getInitialState()) || {};

    const boardId = `cospan-board-${++mountId}`;

    const state = createState(initial);
    const FV = CospanFlowView;
    const t = () => I18N[state.lang] || I18N.en;
    const L = () => FV.STRINGS[state.lang] || FV.STRINGS.en;
    const canInsert = () => Boolean(adapter && typeof adapter.prefillInput === 'function');
    const canDelete = () => Boolean(adapter && typeof adapter.deleteJob === 'function');

    container.textContent = '';
    const root = el('div', 'cospan-board');
    root.dataset.cospanHost = host;
    root.dataset.view = 'list';
    const scrollEl = el('div', 'cospan-scroll');
    const pageWrap = el('div', 'fp-wrap');
    pageWrap.tabIndex = -1;
    pageWrap.hidden = true;
    const barEl = el('div', 'fp-bar');
    const pageErrorBanner = el('div', 'cospan-error-banner fp-error');
    pageErrorBanner.setAttribute('role', 'alert');
    pageErrorBanner.hidden = true;
    const pageErrorText = el('span');
    const pageErrorDismiss = el('button', 'fp-error-dismiss', '×');
    pageErrorDismiss.type = 'button';
    pageErrorDismiss.setAttribute('aria-label', 'Dismiss');
    pageErrorDismiss.addEventListener('click', () => board.actions.setError(''));
    pageErrorBanner.append(pageErrorText, pageErrorDismiss);
    const pageScrollEl = el('div', 'cospan-scroll fp-scroll');
    pageWrap.append(barEl, pageErrorBanner, pageScrollEl);
    root.append(scrollEl, pageWrap);
    container.appendChild(root);

    const board = {
      container,
      adapter,
      state,
      boardId,
      t,
      L,
      canInsert,
      canDelete,
      root,
      scrollEl,
      pageWrap,
      barEl,
      pageErrorBanner,
      pageErrorText,
      pageScrollEl,
      repoSerial: 0,
      generation: 0,
      isCurrent: (version) => !state.destroyed && version === board.generation,
      detailInflight: new Map(),
      opening: new Map(),
      cardRecords: new Map(),
      flowDetailRecs: new Map(),
      mdNodes: new Map(),
    };
    board.actions = new CospanUI.Actions(board);
    board.details = new CospanUI.Details(board);
    board.cards = new CospanUI.Cards(board);
    board.timeline = new CospanUI.Timeline(board);
    board.page = new CospanUI.Page(board);
    board.header = new CospanUI.Header(board);
    board.list = new CospanUI.List(board);
    board.poll = new CospanUI.Poll(board);
    root.addEventListener('keydown', (ev) => {
      if (!state.view) return;
      if (ev.key === 'Escape' || (ev.altKey && ev.key === 'ArrowLeft')) {
        ev.preventDefault?.();
        board.page.closePage();
      }
    });

    return connect(board);
  }

  function connect(board) {
    const { container, adapter, state, poll, header, actions, page, list, mdNodes } = board;
    header.applyScale();
    // Both hosts update CSS in place. Theme changes must never trigger a board fetch.
    const fonts = new MutationObserver(() => {
      if (state.font === 'auto') header.applyScale();
    });
    const targets =
      adapter?.host === 'dsh'
        ? [container, document.body, document.documentElement]
        : [document.documentElement];
    for (const target of targets) {
      fonts.observe(target, { attributeFilter: ['style', 'class'] });
    }
    const onVisibilityChange = () => poll.onVisibilityChange();
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    let observer = null;
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        const last = entries && entries[entries.length - 1];
        if (!last) return;
        state.intersecting = last.isIntersecting;
        if (last.isIntersecting) onVisibilityChange();
        else poll.stopTimers();
      });
      observer.observe(container);
    }

    const unsubscribe =
      adapter && adapter.subscribe
        ? adapter.subscribe((update) => {
            if (state.destroyed) return;
            poll.invalidateRequests();
            if (update?.workspaceLabel !== undefined) state.workspace = update.workspaceLabel || '';
            if (update?.sessionId !== undefined && update.sessionId !== state.callerSessionId) {
              state.callerSessionId = update.sessionId || null;
              state.userPinnedScope = false;
            }
            state.pages.clear();
            state.pinned = [];
            state.sessionBoard = null;
            state.sessionCount = 0;
            state.running = 0;
            state.tempExpanded = false;
            state.indexReady = false;
            state.notice = state.error = state.errorCode = '';
            state.expanded.clear();
            state.expandedBlocks.clear();
            state.details.clear();
            state.attemptSel.clear();
            state.pageExp.clear();
            if (state.view) page.closePage();
            list.renderAll();
            if (poll.isVisible()) void poll.refresh();
          })
        : null;

    list.renderAll();
    if (poll.isVisible()) void poll.refresh();

    return {
      refresh: (opts) => poll.refresh(opts),
      setScope(nextScope) {
        header.applyScopeSelection(nextScope);
      },
      openFlow(flowId) {
        if (actions.topItem(flowId)) page.openPage(flowId);
      },
      destroy() {
        state.destroyed = true;
        poll.stopTimers();
        actions.clearConfirm(state.stopConfirm);
        actions.clearConfirm(state.deleteConfirm);
        mdNodes.clear();
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        }
        fonts.disconnect();
        if (observer) observer.disconnect();
        if (typeof unsubscribe === 'function') unsubscribe();
        container.textContent = '';
      },
    };
  }

  CospanBoard.mount = mount;
}
if (typeof globalThis !== 'undefined') {
  globalThis.CospanBoard = CospanBoard;
}
