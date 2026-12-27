/* global CospanUI */
{
  const { el, svgNode, setText } = CospanUI.dom;
  const { pixelIconMarkup, VEC, CHECK_INLINE_SVG } = CospanUI.icons;
  const { kindOf } = CospanUI.format;
  const { KINDS, FONT_MODES, hostScale, savePreference } = CospanUI.preferences;
  CospanUI.Header = class {
    constructor(board) {
      this.board = board;
      this.capGridSig = '';
      this.createCaps();
      this.createTabs();
    }

    applyScale() {
      const { container, root, state } = this.board;
      const scale =
        state.font === 'auto'
          ? hostScale(container, root.dataset.cospanHost)
          : parseInt(state.font, 10) / 100;
      root.style.setProperty('--cospan-scale', String(scale));
      this.currentScale = scale;
      this.renderFontLabel();
    }

    renderFontLabel() {
      const { state, t } = this.board;
      const text = state.font === 'auto' ? t().fontAuto : state.font;
      const pct = Math.round((this.currentScale || 1) * 100);
      const tipMode = state.font === 'auto' ? `${text} (${pct}%)` : text;
      setText(this.fontBtn, text);
      this.fontBtn.title = t().fontTip(tipMode);
      this.fontBtn.setAttribute('aria-label', this.fontBtn.title);
    }

    createCaps() {
      const { state, scrollEl } = this.board;
      // CUJ 1: Collapsible Quick Dispatch Card
      const capCard = el('div', 'cospan-cap-card');
      const capHeader = el('div', 'cospan-cap-header');
      const capToggle = el('button', 'cospan-cap-toggle');
      capToggle.type = 'button';
      const capLogo = el('span', 'cospan-cap-logo');
      capLogo.appendChild(svgNode(pixelIconMarkup('cospan')));
      const capTitle = el('span', 'cospan-cap-title', 'cospan');
      const capSub = el('span', 'cospan-cap-subtitle');
      const capChevron = el('span', 'cospan-chevron');
      capChevron.dataset.dir = 'right';
      capChevron.appendChild(svgNode(VEC.chevron));
      capToggle.append(capLogo, capTitle, capSub, capChevron);

      const langBtn = el('button', 'cospan-lang-btn');
      langBtn.type = 'button';
      const zhOpt = el('span', 'cospan-lang-opt', '中');
      const enOpt = el('span', 'cospan-lang-opt', 'EN');
      langBtn.append(zhOpt, el('span', 'cospan-lang-sep', '/'), enOpt);
      const capActions = el('div', 'cospan-cap-header-actions');
      this.fontBtn = el('button', 'cospan-font-btn');
      this.fontBtn.type = 'button';
      this.fontBtn.addEventListener('click', () => {
        state.font = FONT_MODES[(FONT_MODES.indexOf(state.font) + 1) % FONT_MODES.length];
        savePreference('font', state.font);
        this.applyScale();
      });
      capActions.append(this.fontBtn, langBtn);
      capHeader.append(capToggle, capActions);

      const capBody = el('div', 'cospan-cap-body');
      const capGrid = el('div', 'cospan-cap-grid');
      const capHintRow = el('div', 'cospan-cap-hint');
      capBody.append(capGrid, capHintRow);
      capCard.append(capHeader, capBody);

      scrollEl.appendChild(capCard);
      capToggle.addEventListener('click', () => {
        state.capExpanded = !state.capExpanded;
        savePreference('cap-open', state.capExpanded);
        this.renderHeaderAndCaps();
      });

      langBtn.addEventListener('click', () => {
        state.lang = state.lang === 'zh' ? 'en' : 'zh';
        savePreference('lang', state.lang);
        this.board.list.renderAll();
      });

      Object.assign(this, {
        capToggle,
        capSub,
        capChevron,
        langBtn,
        zhOpt,
        enOpt,
        capBody,
        capGrid,
        capHintRow,
      });
    }
    createTabs() {
      const { scrollEl, boardId } = this.board;
      // CUJ 2: Delegated Tasks Section
      const section = el('div', 'cospan-section');
      const sectionBar = el('div', 'cospan-section-bar');
      const sectionTitle = el('span', 'cospan-section-title');
      const sectionGlyph = el('span', 'cospan-section-glyph');
      sectionGlyph.appendChild(svgNode(VEC.tasks));
      const sectionTitleText = el('span');
      sectionTitle.append(sectionGlyph, sectionTitleText);

      const sectionControls = el('div', 'cospan-section-controls');
      const segmented = el('div', 'cospan-segmented');
      segmented.setAttribute('role', 'tablist');

      const sessionBtn = el('button', 'cospan-seg-btn');
      sessionBtn.type = 'button';
      sessionBtn.setAttribute('role', 'tab');
      const sessionBtnText = el('span');
      const sessionCountEl = el('span', 'cospan-seg-count', '0');
      sessionBtn.append(sessionBtnText, sessionCountEl);

      const allBtn = el('button', 'cospan-seg-btn');
      allBtn.type = 'button';
      allBtn.setAttribute('role', 'tab');
      const allBtnText = el('span');
      const runningDot = el('span', 'cospan-running-dot');
      runningDot.hidden = true;
      runningDot.setAttribute('role', 'img');
      allBtn.append(allBtnText, runningDot);
      segmented.append(sessionBtn, allBtn);

      const refreshBtn = el('button', 'cospan-icon-btn');
      refreshBtn.type = 'button';
      const refreshGlyph = el('span', 'cospan-refresh-glyph');
      refreshGlyph.appendChild(svgNode(VEC.refresh));
      refreshBtn.appendChild(refreshGlyph);

      sectionControls.append(segmented, refreshBtn);
      sectionBar.append(sectionTitle, sectionControls);

      const stripRow = el('div', 'cospan-strip-row');
      const kindTabs = el('div', 'cospan-kind-tabs');
      kindTabs.setAttribute('role', 'tablist');
      const kindBtns = KINDS.map((kind) => {
        const btn = el('button', 'cospan-kind-btn');
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        const label = el('span');
        const count = el('span', 'cospan-kind-count');
        btn.append(label, count);
        btn.addEventListener('click', () => this.applyKindSelection(kind));
        kindTabs.appendChild(btn);
        return { kind, btn, label, count };
      });
      const sessionRoots = el('span', 'cospan-session-roots');
      stripRow.append(kindTabs, sessionRoots);
      const errorBanner = el('div', 'cospan-error-banner');
      errorBanner.hidden = true;
      const listEl = el('div', 'cospan-task-list');
      listEl.id = boardId + '-list';
      listEl.setAttribute('role', 'tabpanel');
      for (const [scope, btn] of [
        ['session', sessionBtn],
        ['all', allBtn],
      ]) {
        btn.id = boardId + '-' + scope;
        btn.setAttribute('aria-controls', listEl.id);
      }
      for (const group of [segmented, kindTabs]) {
        group.addEventListener('keydown', (event) => {
          const tabs = Array.from(group.children);
          const pos = tabs.indexOf(event.target);
          const next = { ArrowRight: pos + 1, ArrowLeft: pos - 1, Home: 0, End: tabs.length - 1 }[
            event.key
          ];
          if (pos < 0 || next === undefined) return;
          event.preventDefault();
          const tab = tabs[(next + tabs.length) % tabs.length];
          tab.focus();
          tab.click();
        });
      }
      errorBanner.setAttribute('role', 'alert');
      section.append(sectionBar, stripRow, errorBanner, listEl);

      scrollEl.appendChild(section);
      sessionBtn.addEventListener('click', () => this.applyScopeSelection('session'));
      allBtn.addEventListener('click', () => this.applyScopeSelection('all'));
      refreshBtn.addEventListener('click', () => {
        void this.board.poll.handleManualRefresh();
      });

      Object.assign(this, {
        sectionTitleText,
        segmented,
        sessionBtn,
        sessionBtnText,
        sessionCountEl,
        allBtn,
        allBtnText,
        runningDot,
        refreshBtn,
        kindTabs,
        kindBtns,
        sessionRoots,
        errorBanner,
        listEl,
      });
    }

    applyKindSelection(kind) {
      const { state } = this.board;

      const nextKind = KINDS.includes(kind) ? kind : 'all';
      if (state.kind === nextKind) return;
      state.kind = nextKind;
      savePreference('kind', state.kind);
      for (const page of state.pages.values()) {
        page.extra = 0;
        if (page.request && page.request.kind !== nextKind) {
          page.request = null;
          page.waiting = false;
        }
        if (state.scope === 'all' && page.wanted && this.board.poll.isVisible()) {
          void this.board.poll.loadRepo(page, true);
        }
      }
      this.board.list.renderAll();
    }

    applyScopeSelection(nextScope) {
      const { state } = this.board;

      const scope = nextScope === 'session' ? 'session' : 'all';
      state.userPinnedScope = true;
      if (state.scope === scope) return;
      this.board.poll.invalidateRequests();
      state.scope = scope;
      this.board.list.renderAll();
      void this.board.poll.refresh();
    }

    // ───────────── list ─────────────
    renderHeaderAndCaps() {
      const { state, t, canInsert } = this.board;

      const tr = t();
      const insert = canInsert();
      this.capChevron.dataset.open = String(state.capExpanded);
      this.capToggle.setAttribute('aria-expanded', String(state.capExpanded));
      setText(this.capSub, tr.capSub);
      this.zhOpt.dataset.active = String(state.lang === 'zh');
      this.enOpt.dataset.active = String(state.lang === 'en');
      this.langBtn.title = tr.langTip;
      this.renderFontLabel();
      this.capBody.hidden = !state.capExpanded;

      if (state.capExpanded) {
        const nextCapGridSig = JSON.stringify([
          state.lang,
          insert,
          [...state.copiedKeys].filter((k) => k.startsWith('cap:')),
        ]);
        if (this.capGridSig !== nextCapGridSig) {
          this.capGridSig = nextCapGridSig;
          this.capGrid.textContent = '';
          const caps = ['agy', 'codex', 'claude', 'dsh', 'grok', 'delegate', 'flow'];
          for (const id of caps) {
            const cmd = `/cospan-${id}`;
            const copyKey = `cap:${id}`;
            const copied = state.copiedKeys.has(copyKey);
            const item = el('button', 'cospan-cap-item');
            item.type = 'button';
            item.dataset.copied = String(copied);
            const icon = el('span', 'cospan-cap-icon');
            icon.appendChild(svgNode(pixelIconMarkup(id)));
            const cmdRow = el('span', 'cospan-cap-cmd cospan-mono');
            cmdRow.appendChild(el('span', '', cmd));
            if (copied) {
              const doneTag = el('span', 'cospan-cap-copied');
              doneTag.append(
                svgNode(CHECK_INLINE_SVG),
                el('span', '', insert ? tr.insertedInline : tr.copiedInline)
              );
              cmdRow.appendChild(doneTag);
            }
            item.append(icon, cmdRow);
            item.addEventListener(
              'click',
              () => void this.board.actions.triggerDraftOrCopy(`${cmd} `, copyKey)
            );
            this.capGrid.appendChild(item);
          }
          this.capHintRow.textContent = insert ? tr.capHintInsert : tr.capHintCopy;
        }
      }

      setText(this.sectionTitleText, tr.tasksTitle);
      setText(this.sessionBtnText, tr.scopeSession);
      setText(this.allBtnText, tr.scopeAll);
      setText(this.sessionCountEl, state.sessionCount);
      this.runningDot.hidden = !state.running;
      this.runningDot.setAttribute('aria-label', tr.runningCount(state.running));
      this.segmented.setAttribute('aria-label', tr.scopeLabel);
      const inSession = state.scope === 'session';
      this.sessionRoots.hidden = !inSession || state.pinned.length < 2;
      if (!this.sessionRoots.hidden) {
        setText(this.sessionRoots, `${state.pinned[0].label} (+${state.pinned.length - 1})`);
        this.sessionRoots.title = state.pinned.map((repo) => repo.workspace_root).join('\n');
      }
      for (const [btn, active] of [
        [this.sessionBtn, inSession],
        [this.allBtn, !inSession],
      ]) {
        btn.dataset.active = String(active);
        btn.setAttribute('aria-selected', String(active));
        btn.tabIndex = active ? 0 : -1;
      }
      this.listEl.setAttribute('aria-labelledby', inSession ? this.sessionBtn.id : this.allBtn.id);

      this.refreshBtn.dataset.refreshing = String(state.manualRefreshing);
      this.refreshBtn.title = tr.refreshTip;
      this.refreshBtn.setAttribute('aria-label', tr.refreshTip);

      const scoped = state.groups.top;
      this.kindTabs.setAttribute('aria-label', tr.kindFilterTip);
      for (const k of this.kindBtns) {
        setText(k.label, tr.kindLabels[k.kind]);
        // "All" would only repeat the scope count above it.
        k.count.hidden = k.kind === 'all' || !inSession;
        setText(k.count, k.count.hidden ? '' : scoped.filter((j) => kindOf(j) === k.kind).length);
        k.btn.tabIndex = state.kind === k.kind ? 0 : -1;
        k.btn.dataset.active = String(state.kind === k.kind);
        k.btn.setAttribute('aria-selected', String(state.kind === k.kind));
      }
      const errText = this.board.actions.activeErrorText();
      this.errorBanner.hidden = !errText;
      setText(this.errorBanner, errText);
    }
  };
}
