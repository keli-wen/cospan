/* global CospanUI, CospanFlowView */
{
  const FV = CospanFlowView;
  const { el, svgNode, setText, setClass } = CospanUI.dom;
  const { pixelIconMarkup, VEC, statusKey, statusMarkup } = CospanUI.icons;
  const {
    formatClockDuration,
    formatTimeTag,
    fullStamp,
    shortModelLabel,
    liveLine,
    buildMetaTooltip,
  } = CospanUI.format;
  CospanUI.Cards = class {
    constructor(board) {
      this.board = board;
    }

    // ───────────── list rows: flows and standalone jobs look alike at rest ─────────────
    createCardRecord(jobId) {
      const { state } = this.board;

      const card = el('article', 'cospan-task-card');
      const summary = el('button', 'cospan-task-summary');
      summary.type = 'button';

      const iconBox = el('span', 'cospan-task-icon');
      const main = el('span', 'cospan-task-main');
      const titleEl = el('span', 'cospan-task-title');
      const metaEl = el('span', 'cospan-task-meta');
      const modelEl = el('span', 'cospan-task-model');
      const dotEl = el('span', 'cospan-task-dot', '·');
      const snippetEl = el('span', 'cospan-task-snippet');
      const durEl = el('span', 'cospan-dur');
      durEl.hidden = true;
      durEl.appendChild(svgNode(VEC.clock));
      const durText = el('span');
      durEl.appendChild(durText);
      const repoPill = el('span', 'cospan-repo-pill');
      metaEl.append(repoPill, modelEl, dotEl, snippetEl, durEl);
      main.append(titleEl, metaEl);

      const right = el('span', 'cospan-task-right');
      const timeEl = el('span', 'cospan-time-tag');
      const statusEl = el('span', 'cospan-status');
      const chevEl = el('span', 'cospan-chevron');
      chevEl.appendChild(svgNode(VEC.chevron));
      right.append(timeEl, statusEl, chevEl);

      summary.append(iconBox, main, right);
      card.appendChild(summary);

      summary.addEventListener('click', () => {
        const item = this.board.actions.topItem(jobId);
        if (item && item.target === 'flow') {
          this.board.page.openPage(jobId);
          return;
        }
        if (state.expanded.has(jobId)) {
          state.expanded.delete(jobId);
          state.detailQueued.delete(jobId);
          this.renderCardById(jobId);
          return;
        }
        this.board.actions.openCard(jobId);
      });

      return {
        card,
        summary,
        iconBox,
        titleEl,
        repoPill,
        modelEl,
        dotEl,
        snippetEl,
        durEl,
        durText,
        timeEl,
        statusEl,
        chevEl,
        iconTarget: '',
        statusSig: '',
        tipSig: '',
        detail: null,
      };
    }

    flowModelFor(flow) {
      const { state } = this.board;

      const kids = state.groups.kidsByFlow.get(flow.id) || [];
      const detail = state.details.get(flow.id);
      return FV.buildFlowModel(flow, kids, detail && detail.flow_graph);
    }

    updateRowMeta(rec, job) {
      const { t, L } = this.board;

      const tr = t();
      const isFlow = job.target === 'flow';
      const done = statusKey(job.status) === 'done';
      let model;
      let snippet = '';
      let alert = false;
      if (isFlow) {
        model = job.model || 'flow';
        const pos = FV.flowPosition(
          this.flowModelFor(job),
          L(),
          formatClockDuration(job.elapsed_ms)
        );
        snippet = pos.dur ? '' : pos.text;
        alert = Boolean(pos.alert);
      } else {
        model = shortModelLabel(job.model, job.effort);
        if (job.status === 'running') snippet = liveLine(job, tr);
        else if (statusKey(job.status) === 'error') {
          snippet =
            job.reason === 'permission_denied' ? tr.permissionDeniedSnippet : tr.failedSnippet;
          alert = true;
        } else if (statusKey(job.status) === 'attention') {
          snippet =
            job.reason === 'permission_denied' ? tr.permissionDeniedSnippet : tr.attentionSnippet;
          alert = true;
        } else if (job.origin_flow_id) {
          snippet = `${L().origin} · ${job.origin_flow_id}`;
        }
      }
      const showDur = done && !snippet && Number(job.elapsed_ms) > 0;
      setClass(rec.modelEl, `cospan-task-model${isFlow ? ' is-flow' : ''}`);
      setText(rec.modelEl, model);
      rec.dotEl.hidden = !snippet || isFlow;
      rec.snippetEl.hidden = !snippet;
      setClass(rec.snippetEl, `cospan-task-snippet${alert ? ' is-alert' : ''}`);
      setText(rec.snippetEl, snippet);
      rec.durEl.hidden = !showDur;
      if (showDur) {
        setText(rec.durText, formatClockDuration(job.elapsed_ms));
        rec.durEl.title = tr.took(formatClockDuration(job.elapsed_ms));
      }
    }

    updateRowTime(timeEl, job) {
      const { t } = this.board;

      const tr = t();
      if (job.status === 'running' && job.started_at) {
        setClass(timeEl, 'cospan-time-tag is-live');
        timeEl.dataset.runningStart = job.started_at;
        setText(timeEl, formatClockDuration(Date.now() - Date.parse(job.started_at)));
        timeEl.title = '';
        return;
      }
      setClass(timeEl, 'cospan-time-tag');
      delete timeEl.dataset.runningStart;
      const tag = formatTimeTag(job.finished_at || job.started_at, tr);
      const dur = formatClockDuration(job.elapsed_ms);
      setText(timeEl, tag || dur);
      const stamp = fullStamp(job.finished_at || job.started_at || '');
      timeEl.title = stamp ? `${stamp} · ${tr.took(dur)}` : tr.took(dur);
    }

    updateRepoPill(rec, job) {
      const { state } = this.board;
      rec.repoPill.hidden = !state.showRepoPills || !job.workspace_root;
      if (!rec.repoPill.hidden) {
        rec.repoPill.title = job.workspace_root;
        setText(
          rec.repoPill,
          job.workspace_root.split(/[\\/]/u).filter(Boolean).pop() || job.workspace_root
        );
      }
    }

    updateCardRecord(rec, job) {
      const { state, t, L } = this.board;

      const tr = t();
      const isFlow = job.target === 'flow';
      const isRunning = job.status === 'running';
      const isExpanded = !isFlow && state.expanded.has(job.id);
      rec.card.dataset.running = String(isRunning);
      rec.card.dataset.kind = isFlow ? 'flow' : 'job';
      rec.card.dataset.open = String(isExpanded);
      if (isFlow) rec.summary.removeAttribute?.('aria-expanded');
      else rec.summary.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');

      rec.chevEl.dataset.dir = isFlow ? 'right' : 'down';
      rec.chevEl.dataset.open = String(isExpanded);

      const targetId = isFlow ? 'flow' : job.target || 'agy';
      if (rec.iconTarget !== targetId) {
        rec.iconBox.textContent = '';
        rec.iconBox.appendChild(svgNode(pixelIconMarkup(targetId)));
        rec.iconTarget = targetId;
      }

      const title = job.prompt_preview || (job.placeholder ? L().unknownFlow : job.id);
      setText(rec.titleEl, title);
      this.updateRepoPill(rec, job);
      this.updateRowMeta(rec, job);
      const tip = buildMetaTooltip(job, tr);
      if (rec.tipSig !== tip) {
        rec.summary.title = tip;
        rec.tipSig = tip;
      }
      this.updateRowTime(rec.timeEl, job);

      const statusSig = job.status;
      if (rec.statusSig !== statusSig) {
        rec.statusEl.innerHTML = statusMarkup(job.status);

        rec.statusSig = statusSig;
      }
      const stKey = statusKey(job.status);
      rec.statusEl.title = L().state[stKey === 'attention' && isFlow ? 'blocked' : stKey] || '';

      if (!isExpanded) {
        if (rec.detail) {
          rec.detail.wrap.remove();
          rec.detail = null;
        }
        return;
      }

      if (!rec.detail) {
        rec.detail = this.board.details.createDetailRecord(job.id);
        rec.card.appendChild(rec.detail.wrap);
      }
      this.board.details.updateDetailRecord(rec.detail, job);
    }

    renderCardById(jobId) {
      const { state, cardRecords } = this.board;

      const rec = cardRecords.get(jobId);
      const job = this.board.actions.topItem(jobId);
      if (rec && job) this.updateCardRecord(rec, job);
      if (state.view) this.board.page.renderPage();
    }
  };
}
