/* global CospanUI */
{
  const { copyTextSafe } = CospanUI.dom;
  const STOP_CONFIRM_MS = 3000;
  const { OPEN_WAIT_MS } = CospanUI;
  CospanUI.Actions = class {
    constructor(board) {
      this.board = board;
    }

    markCopied(key) {
      const { state } = this.board;

      state.copiedKeys.add(key);
      this.board.list.renderAll();
      setTimeout(() => {
        if (state.destroyed) return;
        state.copiedKeys.delete(key);
        this.board.list.renderAll();
      }, 1500);
    }

    async triggerDraftOrCopy(text, copyKey) {
      const { adapter, canInsert } = this.board;

      if (canInsert()) {
        try {
          await adapter.prefillInput(text);
        } catch {
          /* ignore */
        }
      }
      await copyTextSafe(text);
      this.markCopied(copyKey);
    }

    // ───────────── details ─────────────
    topItem(id) {
      const { state } = this.board;

      return state.groups.top.find((j) => j.id === id) || null;
    }

    findJob(id) {
      const { state } = this.board;

      return state.jobs.find((j) => j.id === id) || this.topItem(id);
    }

    isDetailWanted(jobId) {
      const { state } = this.board;

      return state.expanded.has(jobId) || jobId === state.view || state.pageDetailIds.has(jobId);
    }

    // Resolves when this job's record settles, including a fetch that is already in flight.
    loadDetail(jobId, force) {
      const { adapter, detailInflight, state } = this.board;

      if (state.destroyed || !adapter || !adapter.fetchDetail) return Promise.resolve();
      const pending = detailInflight.get(jobId);
      if (pending) {
        if (force) state.detailQueued.add(jobId);
        return pending.promise;
      }
      const job = this.findJob(jobId);
      if (!job || job.placeholder) return Promise.resolve();
      const request = {};
      detailInflight.set(jobId, request);
      request.promise = this.fetchDetailOnce(job, request);
      return request.promise;
    }

    async fetchDetailOnce(job, request) {
      const { adapter, detailInflight, state } = this.board;

      const jobId = job.id;
      let detail;
      try {
        detail = await adapter.fetchDetail(jobId, job.workspace_root);
      } catch {
        /* A subsequent visible poll retries a missing detail. */
      }
      if (state.destroyed || detailInflight.get(jobId) !== request) return;
      detailInflight.delete(jobId);
      if (detail && detail.ok !== false) state.details.set(jobId, detail);
      this.board.cards.renderCardById(jobId);
      if (state.detailQueued.has(jobId)) {
        const stillRelevant = this.isDetailWanted(jobId) && Boolean(this.findJob(jobId));
        if (!stillRelevant) {
          state.detailQueued.delete(jobId);
        } else if (this.board.poll.isVisible()) {
          state.detailQueued.delete(jobId);
          void this.loadDetail(jobId, false);
        }
      }
    }

    // Expand in one step: hold the click until the record is in (or OPEN_WAIT_MS passes), so
    // a card never opens with placeholders and then grows a second time.
    whenDetailReady(jobId, key, open) {
      const { opening, state } = this.board;

      if (!jobId || state.details.has(jobId)) {
        open();
        if (jobId) void this.loadDetail(jobId, false);
        return;
      }
      if (opening.has(key)) return;
      const intent = { jobId };
      opening.set(key, intent);
      const wait = new Promise((resolve) => setTimeout(resolve, OPEN_WAIT_MS));
      void Promise.race([this.loadDetail(jobId, false), wait]).then(() => {
        if (state.destroyed || opening.get(key) !== intent) return;
        opening.delete(key);
        if (this.findJob(jobId)) open();
      });
    }

    openCard(jobId) {
      const { state } = this.board;

      this.whenDetailReady(jobId, `card:${jobId}`, () => {
        if (state.expanded.has(jobId)) return;
        state.expanded.add(jobId);
        this.board.cards.renderCardById(jobId);
      });
    }

    activeErrorText() {
      const { state, t } = this.board;

      if (state.errorCode === 'SIDECAR_OUTDATED') return t().sidecarOutdated;
      return state.error || '';
    }

    setError(message, code = '') {
      const { state } = this.board;

      state.error = message || '';
      state.errorCode = code || '';
      this.board.header.renderHeaderAndCaps();
      if (state.view) this.board.page.renderPage();
    }

    clearConfirm(map, id) {
      if (id === undefined) {
        for (const timer of map.values()) clearTimeout(timer);
        map.clear();
        return;
      }
      const timer = map.get(id);
      if (timer) clearTimeout(timer);
      map.delete(id);
    }

    armTwoStep(map, id, onConfirm, onRender) {
      const { state } = this.board;

      if (map.has(id)) {
        this.clearConfirm(map, id);
        onConfirm();
        return;
      }
      map.set(
        id,
        setTimeout(() => {
          map.delete(id);
          if (!state.destroyed) onRender();
        }, STOP_CONFIRM_MS)
      );
      onRender();
    }

    async handleCancel(jobId) {
      const { adapter, isCurrent, state } = this.board;

      if (state.destroyed || !adapter || !adapter.cancelJob || state.canceling.has(jobId)) return;
      const job = this.findJob(jobId);
      if (!job || job.placeholder) return;
      const version = this.board.generation;
      state.canceling.add(jobId);
      this.board.cards.renderCardById(jobId);
      let cancelError = '';
      try {
        const res = await adapter.cancelJob(jobId, job.workspace_root);
        if (res && res.ok === false && res.message) cancelError = res.message;
      } catch (err) {
        cancelError = (err && err.message) || 'Failed to cancel task.';
      }
      if (isCurrent(version)) {
        state.canceling.delete(jobId);
        await this.board.poll.refresh();
        if (isCurrent(version) && cancelError) this.setError(cancelError);
      }
    }

    armOrDelete(jobId) {
      const { state } = this.board;

      this.armTwoStep(
        state.deleteConfirm,
        jobId,
        () => void this.handleDelete(jobId),
        () => this.board.cards.renderCardById(jobId)
      );
    }

    async handleDelete(jobId) {
      const { adapter, isCurrent, state, canDelete } = this.board;

      if (state.destroyed || !canDelete() || state.deleting.has(jobId)) return;
      const job = this.findJob(jobId);
      if (!job || job.can_cancel || job.status === 'running') return;
      const version = this.board.generation;
      state.deleting.add(jobId);
      this.board.cards.renderCardById(jobId);
      let deleteError = '';
      try {
        const res = await adapter.deleteJob(jobId, job.workspace_root);
        if (res && res.ok === false) {
          deleteError = res.message || res.error || 'Failed to delete task.';
        }
      } catch (err) {
        deleteError = (err && err.message) || 'Failed to delete task.';
      }
      if (isCurrent(version)) {
        state.deleting.delete(jobId);
        if (!deleteError) {
          state.expanded.delete(jobId);
          state.detailQueued.delete(jobId);
          state.details.delete(jobId);
          state.pageExp.delete(jobId);
          if (state.view === jobId) this.board.page.closePage();
        }
        await this.board.poll.refresh();
        if (isCurrent(version) && deleteError) this.setError(deleteError);
      }
    }
  };
}
