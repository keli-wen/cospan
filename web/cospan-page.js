/* global CospanUI, CospanFlowView */
{
  const FV = CospanFlowView;
  const hv = CospanFlowView.h;
  const { setText, renderFormattedMarkdown, copyTextSafe } = CospanUI.dom;
  const { pixelIconMarkup, VEC, statusKey, statusMarkup } = CospanUI.icons;
  const { formatClockDuration, formatTimeTag, isLongBlock, stripFlowFooter } = CospanUI.format;
  CospanUI.Page = class {
    constructor(board) {
      this.board = board;
    }

    // ───────────── flow page ─────────────
    expSet(flowId) {
      const { state } = this.board;

      if (!state.pageExp.has(flowId)) state.pageExp.set(flowId, new Set());
      return state.pageExp.get(flowId);
    }

    scrollToRow(rowKey) {
      const { pageScrollEl } = this.board;

      const rowNode = Array.from(pageScrollEl.querySelectorAll('.fp-job')).find(
        (n) => n.dataset.row === rowKey
      );
      if (!rowNode || typeof rowNode.getBoundingClientRect !== 'function') return;
      const r = rowNode.getBoundingClientRect();
      const s = pageScrollEl.getBoundingClientRect();
      if (r.top < s.top) pageScrollEl.scrollTop += r.top - s.top - 12;
      else if (r.bottom > s.bottom) {
        pageScrollEl.scrollTop += Math.min(r.bottom - s.bottom + 12, r.top - s.top - 12);
      }
      const btn = rowNode.querySelector('.fp-row');
      if (btn && typeof btn.focus === 'function') btn.focus({ preventScroll: true });
    }

    toggleRow(flowId, rowKey, jobId) {
      const { state } = this.board;

      const set = this.expSet(flowId);
      if (set.has(rowKey)) {
        set.delete(rowKey);
        this.renderPage();
        return;
      }
      this.board.actions.whenDetailReady(jobId, `row:${flowId}|${rowKey}`, () => {
        if (state.view !== flowId || set.has(rowKey)) return;
        set.add(rowKey);
        this.renderPage();
      });
    }

    revealRow(flowId, rowKey) {
      const { state } = this.board;

      if (!rowKey) return;
      this.expSet(flowId).add(rowKey);
      state.reveal = rowKey;
      this.renderPage();
    }

    openPage(flowId) {
      const { state, root, scrollEl, pageWrap, pageScrollEl } = this.board;

      state.listScroll = scrollEl.scrollTop || 0;
      state.view = flowId;
      // A poll started before this click may omit a newly terminal flow.
      if (state.scope === 'all') {
        for (const page of state.pages.values()) {
          if (page.request && page.groups?.top.some((job) => job.id === flowId))
            void this.board.poll.loadRepo(page, true);
        }
      }
      state.entered = new Set(
        state.groups.top.filter((j) => j.id !== flowId && j.status === 'running').map((j) => j.id)
      );
      scrollEl.hidden = true;
      pageWrap.hidden = false;
      root.dataset.view = 'page';
      pageScrollEl.scrollTop = 0;
      this.renderPage();
      void this.board.actions.loadDetail(flowId, false);
      if (typeof pageWrap.focus === 'function') pageWrap.focus({ preventScroll: true });
    }

    closePage() {
      const {
        state,
        root,
        scrollEl,
        pageWrap,
        barEl,
        pageScrollEl,
        cardRecords,
        flowDetailRecs,
        mdNodes,
      } = this.board;

      const flowId = state.view;
      if (!flowId) return;
      state.view = null;
      state.pageDetailIds = new Set();
      mdNodes.clear();
      this.board.actions.clearConfirm(state.stopConfirm);
      this.board.actions.clearConfirm(state.deleteConfirm, flowId);
      pageWrap.hidden = true;
      pageScrollEl.replaceChildren();
      barEl.replaceChildren();
      flowDetailRecs.clear();
      scrollEl.hidden = false;
      root.dataset.view = 'list';
      this.board.list.renderAll();
      scrollEl.scrollTop = state.listScroll;
      const rec = cardRecords.get(flowId);
      if (rec && typeof rec.summary.focus === 'function')
        rec.summary.focus({ preventScroll: true });
    }

    stopButtonV(flow) {
      const { state, t } = this.board;

      const tr = t();
      const id = flow.id;
      if (state.canceling.has(id)) {
        return hv(
          'button',
          {
            key: 'stop',
            class: 'cospan-btn is-danger fp-stop',
            attrs: { type: 'button', 'aria-disabled': 'true' },
          },
          tr.cancelingBtn
        );
      }
      const confirming = state.stopConfirm.has(id);
      return hv(
        'button',
        {
          key: 'stop',
          class: `cospan-btn is-danger fp-stop${confirming ? ' is-confirm' : ''}`,
          attrs: { type: 'button', title: confirming ? tr.stopConfirmTip : tr.stopTip },
          onclick: () =>
            this.board.actions.armTwoStep(
              state.stopConfirm,
              id,
              () => void this.board.actions.handleCancel(id),
              () => this.renderPage()
            ),
        },
        confirming ? null : hv('span', { class: 'fp-chip-icon is-stop', html: VEC.stop }),
        hv('span', null, confirming ? tr.stopConfirm : tr.stopFlow)
      );
    }

    deleteFlowButtonV(flow) {
      const { state, t, canDelete } = this.board;

      if (!canDelete()) return null;
      const tr = t();
      const id = flow.id;
      if (state.deleting.has(id)) {
        return hv(
          'button',
          {
            key: 'del',
            class: 'cospan-btn is-quiet fp-stop',
            attrs: { type: 'button', 'aria-disabled': 'true' },
          },
          tr.deletingBtn
        );
      }
      const confirming = state.deleteConfirm.has(id);
      return hv(
        'button',
        {
          key: 'del',
          class: `cospan-btn is-quiet fp-stop${confirming ? ' is-confirm' : ''}`,
          attrs: {
            type: 'button',
            title: confirming ? tr.deleteFlowConfirmTip : tr.deleteTip,
          },
          onclick: () => this.board.actions.armOrDelete(id),
        },
        confirming ? null : hv('span', { class: 'fp-chip-icon', html: VEC.trash }),
        hv('span', null, confirming ? tr.deleteConfirm : tr.deleteBtn)
      );
    }

    pageHeadV(model) {
      const { t, L } = this.board;

      const tr = t();
      const flow = model.flow;
      const running = flow.status === 'running';
      const canCancel = flow.can_cancel || running;
      const title = flow.prompt_preview || (flow.placeholder ? L().unknownFlow : flow.id);
      const ago = formatTimeTag(flow.finished_at || flow.started_at, tr);
      const dur = formatClockDuration(flow.elapsed_ms);
      const time = running
        ? this.board.timeline.timeV(flow, 'time')
        : hv(
            'span',
            { key: 'time', class: 'fp-when' },
            ago ? hv('span', { class: 'cospan-time-tag' }, ago) : null,
            hv(
              'span',
              { class: 'cospan-dur', attrs: { title: tr.took(dur) } },
              hv('span', { class: 'cospan-dur-icon', html: VEC.clock }),
              hv('span', null, dur)
            )
          );
      return hv(
        'header',
        { key: 'head', class: 'fp-head' },
        hv('span', { class: 'fp-tile', html: pixelIconMarkup('flow') }),
        hv(
          'div',
          { class: 'fp-head-main' },
          hv('h2', { class: 'fp-title', attrs: { title } }, title),
          hv(
            'div',
            { class: 'fp-sub' },
            hv('span', { key: 'name', class: 'fp-flow-name' }, model.name),
            time,
            hv('span', {
              key: 'status',
              class: 'cospan-status',
              html: statusMarkup(model.blocked && !running ? 'attention' : flow.status),
            }),
            canCancel
              ? !flow.placeholder
                ? this.stopButtonV(flow)
                : null
              : this.deleteFlowButtonV(flow)
          )
        )
      );
    }

    mdNodeFor(key, text) {
      const { mdNodes } = this.board;

      const cached = mdNodes.get(key);
      if (cached && cached.text === text) return cached.node;
      const node = renderFormattedMarkdown(text);
      mdNodes.set(key, { text, node });
      return node;
    }

    // The flow page reuses the job Q/A card: same well/sheet, same single expand bar.
    qaCardV({ key, kind, label, text, long }) {
      const { state, t, pageScrollEl } = this.board;

      const tr = t();
      const blockKey = `page:${state.view}:${key}`;
      const copyKey = `copy:${blockKey}`;
      const copied = state.copiedKeys.has(copyKey);
      const isLong =
        long !== undefined
          ? long
          : kind === 'reply'
            ? isLongBlock(text, 6, 280)
            : isLongBlock(text, 3, 150);
      const open = state.expandedBlocks.has(blockKey);
      const toggle = () => {
        if (open) {
          state.expandedBlocks.delete(blockKey);
          const vp = pageScrollEl.querySelector(`[data-qa="${key}"] .cospan-qa-viewport`);
          if (vp) vp.scrollTop = 0;
        } else state.expandedBlocks.add(blockKey);
        this.renderPage();
      };
      const copy = () =>
        void copyTextSafe(text).then((ok) => {
          if (ok && !state.destroyed) this.board.actions.markCopied(copyKey);
        });
      return hv(
        'section',
        { key, class: 'cospan-qa-card', data: { kind, qa: key } },
        hv(
          'div',
          { class: 'cospan-qa-head' },
          hv(
            'span',
            { class: 'cospan-qa-badge' },
            hv('span', {
              class: 'cospan-qa-glyph',
              data: { kind },
              html: kind === 'reply' ? VEC.reply : VEC.query,
            }),
            hv('span', null, label)
          ),
          hv(
            'div',
            { class: 'cospan-qa-actions' },
            hv(
              'button',
              {
                class: 'cospan-link-btn',
                data: { copied: String(copied) },
                attrs: { type: 'button' },
                onclick: copy,
              },
              copied ? tr.copiedInline : tr.copyText
            )
          )
        ),
        hv(
          'div',
          {
            key: 'vp',
            class: 'cospan-qa-viewport',
            data: { kind, state: !isLong ? 'short' : open ? 'expanded' : 'collapsed' },
          },
          { node: this.mdNodeFor(`${state.view}:${key}`, text) }
        ),
        isLong
          ? hv(
              'button',
              {
                key: 'bar',
                class: 'cospan-expand-bar',
                attrs: { type: 'button', 'aria-expanded': String(open) },
                onclick: toggle,
              },
              open ? `${tr.collapseText} ▴` : `${tr.expandText} ▾`
            )
          : null
      );
    }

    pageResultV(model, detail) {
      const { detailInflight, t, L } = this.board;

      const tr = t();
      const lx = L();
      const flow = model.flow;
      if (flow.status === 'running') return null;
      if (model.blocked) {
        const j = model.blocked;
        const key = this.board.timeline.rowKeyFor(model, j);
        return hv(
          'section',
          {
            key: 'result',
            class: 'fp-result is-blocked',
            attrs: { 'aria-label': lx.state.blocked },
          },
          hv('div', { class: 'fp-result-label' }, lx.posBlocked(FV.whereOf(j, lx))),
          j.summary ? hv('div', { class: 'fp-result-text' }, j.summary) : null,
          key
            ? hv(
                'button',
                {
                  key: 'goto',
                  class: 'fp-result-link',
                  attrs: { type: 'button' },
                  onclick: () => this.revealRow(flow.id, key),
                },
                hv('span', null, tr.viewJob(FV.jobLabel(j, lx))),
                hv('span', { class: 'fp-link-chev', html: VEC.chevron })
              )
            : null
        );
      }
      const failed = statusKey(flow.status) === 'error' || statusKey(flow.status) === 'canceled';
      if (failed) {
        const label = statusKey(flow.status) === 'error' ? tr.flowFailed : tr.flowStopped;
        const reason = (detail && detail.job && detail.job.reason) || flow.reason || '';
        return hv(
          'section',
          {
            key: 'result',
            class: `fp-result${statusKey(flow.status) === 'error' ? ' is-blocked' : ''}`,
          },
          hv('div', { class: 'fp-result-label' }, label),
          reason ? hv('div', { class: 'fp-result-text' }, reason) : null
        );
      }
      if (flow.placeholder) return null;
      const text = stripFlowFooter(detail && detail.result_text);
      if (!text && !detailInflight.has(flow.id)) return null;
      return this.qaCardV({
        key: 'result',
        kind: 'reply',
        label: tr.resultLabel,
        text: text || tr.loadingDetail,
        long: text ? undefined : false,
      });
    }

    pageFootV(model, detail) {
      const { state, t, canInsert } = this.board;

      const tr = t();
      const flow = model.flow;
      const input = (detail && detail.prompt) || flow.prompt_preview || '';
      const insert = canInsert();
      const copyKey = `trace:${flow.id}`;
      const copied = state.copiedKeys.has(copyKey);
      const draft = this.board.details.jobActionText(flow, 'trace');
      return hv(
        'footer',
        { key: 'foot', class: 'fp-foot' },
        input
          ? this.qaCardV({ key: 'task', kind: 'query', label: tr.taskText, text: input })
          : null,
        hv(
          'div',
          { key: 'meta', class: 'fp-foot-row' },
          flow.caller_match
            ? hv('span', { key: 'session', class: 'cospan-meta-chip is-session' }, tr.thisSession)
            : null,
          flow.worktree_name
            ? hv(
                'span',
                {
                  key: 'wt',
                  class: 'cospan-meta-chip is-worktree cospan-mono',
                  attrs: { title: flow.workspace_root || flow.worktree_name },
                },
                hv('span', { class: 'fp-chip-icon', html: VEC.branch }),
                hv('span', null, flow.worktree_name)
              )
            : null,
          hv(
            'span',
            { key: 'id', class: 'cospan-id-chip cospan-mono', attrs: { title: flow.id } },
            flow.id
          ),
          flow.placeholder
            ? null
            : hv(
                'button',
                {
                  key: 'copy',
                  class: 'cospan-btn',
                  data: { done: String(copied) },
                  attrs: { type: 'button', title: draft },
                  onclick: () => void this.board.actions.triggerDraftOrCopy(draft, copyKey),
                },
                copied
                  ? insert
                    ? tr.insertedInline
                    : tr.copiedInline
                  : insert
                    ? tr.traceInsert
                    : tr.traceCopy
              )
        )
      );
    }

    awarenessV() {
      const { state, t } = this.board;

      const tr = t();
      const others = state.groups.top.filter((j) => j.id !== state.view);
      const runningN = others.filter((j) => j.status === 'running').length;
      const ended = [...state.entered]
        .map((id) => others.find((j) => j.id === id))
        .filter((j) => j && j.status !== 'running');
      const alerts = ended.filter((j) =>
        ['attention', 'error'].includes(statusKey(j.status))
      ).length;
      const calm = ended.length - alerts;
      const parts = [];
      if (runningN) parts.push(tr.othersRunning(runningN));
      if (calm) parts.push(tr.justEnded(calm));
      const sep = state.lang === 'zh' ? '，' : ', ';
      return hv(
        'span',
        { key: 'aware', class: 'fp-aware' },
        hv('span', null, parts.join(sep)),
        alerts
          ? hv('span', { class: 'is-alert' }, `${parts.length ? sep : ''}${tr.needAction(alerts)}`)
          : null
      );
    }

    renderPage() {
      const {
        state,
        t,
        L,
        pageWrap,
        barEl,
        pageErrorBanner,
        pageErrorText,
        pageScrollEl,
        flowDetailRecs,
      } = this.board;

      if (!state.view || state.destroyed) return;
      const flow = this.board.actions.topItem(state.view);
      if (!flow) {
        this.closePage();
        return;
      }
      const doc = typeof document !== 'undefined' ? document : null;
      const hadFocus = Boolean(
        doc && doc.activeElement && pageWrap.contains && pageWrap.contains(doc.activeElement)
      );
      const detail = state.details.get(flow.id) || null;
      const model = this.board.cards.flowModelFor(flow);
      const tr = t();
      const errText = this.board.actions.activeErrorText();
      pageErrorBanner.hidden = !errText;
      setText(pageErrorText, errText);
      state.pageDetailIds = new Set();
      FV.patch(barEl, [
        hv(
          'button',
          {
            key: 'back',
            class: 'fp-back',
            attrs: { type: 'button', title: L().backTip },
            onclick: () => this.closePage(),
          },
          hv('span', { class: 'fp-back-icon', html: VEC.back }),
          hv('span', null, tr.tasksTitle)
        ),
        this.awarenessV(),
      ]);
      FV.patch(
        pageScrollEl,
        [
          this.pageHeadV(model),
          this.pageResultV(model, detail),
          this.board.timeline.stagesV(model),
          this.pageFootV(model, detail),
        ].filter(Boolean)
      );
      for (const id of [...flowDetailRecs.keys()]) {
        if (!state.pageDetailIds.has(id)) flowDetailRecs.delete(id);
      }
      if (hadFocus && !pageWrap.contains(doc.activeElement)) {
        const back = barEl.querySelector('.fp-back');
        if (back && typeof back.focus === 'function') back.focus({ preventScroll: true });
      }
      if (state.reveal) {
        const key = state.reveal;
        state.reveal = null;
        this.scrollToRow(key);
      }
    }
  };
}
