/* global CospanUI, CospanFlowView */
{
  const FV = CospanFlowView;
  const { el, svgNode, setText, setClass, renderFormattedMarkdown, copyTextSafe } = CospanUI.dom;
  const { VEC, CHECK_INLINE_SVG } = CospanUI.icons;
  const { collapseActivities, isLongBlock, formatEvalReply } = CospanUI.format;
  CospanUI.Details = class {
    constructor(board) {
      this.board = board;
    }

    updateLiveStrip(strip, detailRec, job, detail) {
      const { t } = this.board;

      const tr = t();
      const isRunning = job.status === 'running';
      strip.hidden = !isRunning;
      if (!isRunning) return;
      const acts =
        (detail && detail.progress && detail.progress.recent_activities) ||
        job.recent_activities ||
        [];
      const steps = collapseActivities(acts);
      const nextSig = JSON.stringify([steps, steps.length === 0 ? tr.liveWaiting : '']);
      if (detailRec.liveSig === nextSig) return;
      detailRec.liveSig = nextSig;
      strip.textContent = '';
      if (steps.length === 0) {
        const ph = el('span', 'cospan-step-pill is-current is-placeholder');
        ph.appendChild(el('span', 'cospan-step-pill-label', tr.liveWaiting));
        strip.appendChild(ph);
        return;
      }
      steps.forEach((step, idx) => {
        const pill = el('span', idx === 0 ? 'cospan-step-pill is-current' : 'cospan-step-pill');
        pill.title = step.label;
        pill.appendChild(el('span', 'cospan-step-pill-label', step.label));
        if (step.count > 1) {
          pill.appendChild(el('span', 'cospan-step-pill-count cospan-mono', `×${step.count}`));
        }
        strip.appendChild(pill);
      });
    }

    createQaCardRecord(kind, jobId, blockKey, isReply) {
      const { state } = this.board;

      const card = el('div', 'cospan-qa-card');
      card.dataset.kind = kind;

      const head = el('div', 'cospan-qa-head');
      const badge = el('span', 'cospan-qa-badge');
      const glyph = el('span', 'cospan-qa-glyph');
      glyph.dataset.kind = kind;
      glyph.appendChild(svgNode(isReply ? VEC.reply : VEC.query));
      const labelEl = el('span', '');
      badge.append(glyph, labelEl);

      const actions = el('div', 'cospan-qa-actions');
      const toggleBlock = (ev) => {
        ev.stopPropagation();
        if (state.expandedBlocks.has(blockKey)) state.expandedBlocks.delete(blockKey);
        else state.expandedBlocks.add(blockKey);
        this.board.cards.renderCardById(jobId);
      };

      const copyKey = `copy:${blockKey}`;
      const copyBtn = el('button', 'cospan-link-btn');
      copyBtn.type = 'button';

      const viewport = el('div', 'cospan-qa-viewport');
      viewport.dataset.kind = kind;

      const expBar = el('button', 'cospan-expand-bar');
      expBar.type = 'button';
      expBar.hidden = true;
      expBar.addEventListener('click', toggleBlock);

      const qaRec = {
        card,
        labelEl,
        copyBtn,
        viewport,
        expBar,
        isReply,
        blockKey,
        copyKey,
        currentText: '',
        labelText: '',
        expLabel: '',
        copySig: '',
        textSig: null,
        viewState: '',
      };

      copyBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void copyTextSafe(qaRec.currentText).then((ok) => {
          if (ok && !state.destroyed) this.board.actions.markCopied(copyKey);
        });
      });

      actions.append(copyBtn);
      head.append(badge, actions);
      card.append(head, viewport, expBar);
      return qaRec;
    }

    updateCopyButton(qaRec, tr) {
      const { state } = this.board;
      const copied = state.copiedKeys.has(qaRec.copyKey);
      const copyLabel = copied ? tr.copiedInline : tr.copyText;
      const nextCopySig = `${copied}:${copyLabel}`;
      if (qaRec.copySig !== nextCopySig) {
        qaRec.copySig = nextCopySig;
        qaRec.copyBtn.dataset.copied = String(copied);
        qaRec.copyBtn.textContent = '';
        if (copied) {
          qaRec.copyBtn.append(svgNode(CHECK_INLINE_SVG), el('span', '', copyLabel));
        } else {
          qaRec.copyBtn.appendChild(el('span', '', copyLabel));
        }
      }
    }

    updateQaCardRecord(qaRec, text, labelOverride) {
      const { state, t } = this.board;

      const tr = t();
      const safeText = String(text || '');
      qaRec.currentText = safeText;

      const nextLabel = labelOverride || (qaRec.isReply ? tr.replyLabel : tr.queryLabel);
      if (qaRec.labelText !== nextLabel) {
        qaRec.labelEl.textContent = nextLabel;
        qaRec.labelText = nextLabel;
      }

      const long = qaRec.isReply ? isLongBlock(safeText, 6, 280) : isLongBlock(safeText, 3, 150);
      const isExp = state.expandedBlocks.has(qaRec.blockKey);

      qaRec.expBar.hidden = !long;
      if (long) {
        const nextExpLabel = isExp ? `${tr.collapseText} ▴` : `${tr.expandText} ▾`;
        if (qaRec.expLabel !== nextExpLabel) {
          qaRec.expBar.textContent = nextExpLabel;
          qaRec.expLabel = nextExpLabel;
        }
      }

      this.updateCopyButton(qaRec, tr);
      const nextState = !long ? 'short' : isExp ? 'expanded' : 'collapsed';
      if (qaRec.viewState !== nextState) {
        qaRec.viewport.dataset.state = nextState;
        qaRec.viewState = nextState;
        if (nextState !== 'expanded') {
          qaRec.viewport.scrollTop = 0;
        }
      }

      if (qaRec.textSig !== safeText) {
        const prevTop = qaRec.viewport.scrollTop || 0;
        const mdNode = renderFormattedMarkdown(safeText);
        if (typeof qaRec.viewport.replaceChildren === 'function') {
          qaRec.viewport.replaceChildren(mdNode);
        } else {
          qaRec.viewport.textContent = '';
          qaRec.viewport.appendChild(mdNode);
        }
        if (nextState === 'expanded' && prevTop > 0) {
          qaRec.viewport.scrollTop = prevTop;
        }
        qaRec.textSig = safeText;
      }
    }

    // One job detail component, used by standalone rows and by rows on the flow page.
    createDetailRecord(jobId) {
      const { state } = this.board;

      const wrap = el('div', 'cospan-task-detail');
      const chips = el('div', 'cospan-meta-strip');
      const extras = el('div', 'cospan-detail-extras');
      extras.hidden = true;
      const liveStrip = el('div', 'cospan-live-strip');
      liveStrip.hidden = true;

      const qaStack = el('div', 'cospan-qa-stack');
      const queryCard = this.createQaCardRecord('query', jobId, `${jobId}:q`, false);
      const replyCard = this.createQaCardRecord('reply', jobId, `${jobId}:r`, true);
      replyCard.card.appendChild(liveStrip);
      qaStack.append(queryCard.card, replyCard.card);

      // Touched files: one quiet line, expanded on demand, paths relative to the workspace.
      const filesWrap = el('div', 'cospan-files');
      filesWrap.hidden = true;
      const filesToggle = el('button', 'cospan-files-toggle');
      filesToggle.type = 'button';
      const filesIcon = el('span', 'cospan-files-icon');
      filesIcon.appendChild(svgNode(VEC.files));
      const filesLabel = el('span', 'cospan-files-label');
      const filesChev = el('span', 'cospan-chevron');
      filesChev.dataset.dir = 'right';
      filesChev.appendChild(svgNode(VEC.chevron));
      filesToggle.append(filesIcon, filesLabel, filesChev);
      filesToggle.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const key = `files:${jobId}`;
        if (state.expandedBlocks.has(key)) state.expandedBlocks.delete(key);
        else state.expandedBlocks.add(key);
        this.board.cards.renderCardById(jobId);
      });
      const filesList = el('div', 'cospan-files-list');
      filesList.hidden = true;
      filesWrap.append(filesToggle, filesList);
      const spawned = el('div', 'cospan-detail-spawned');
      spawned.hidden = true;

      const footer = el('div', 'cospan-continue-bar');
      const meta = el('div', 'cospan-footer-meta');
      const footerActions = el('div', 'cospan-footer-actions');

      const cancelBtn = el('button', 'cospan-cancel-btn');
      cancelBtn.type = 'button';
      cancelBtn.hidden = true;
      cancelBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this.board.actions.handleCancel(jobId);
      });

      const deleteBtn = el('button', 'cospan-delete-btn');
      deleteBtn.type = 'button';
      deleteBtn.hidden = true;
      deleteBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.board.actions.armOrDelete(jobId);
      });

      const contBtn = el('button', 'cospan-continue-btn');
      contBtn.type = 'button';

      const detailRec = {
        wrap,
        chips,
        extras,
        liveStrip,
        queryCard,
        replyCard,
        filesWrap,
        filesToggle,
        filesLabel,
        filesChev,
        filesList,
        spawned,
        meta,
        cancelBtn,
        deleteBtn,
        contBtn,
        chipsSig: '',
        liveSig: '',
        filesSig: '',
        metaSig: '',
        cancelSig: '',
        deleteSig: '',
        contSig: '',
        contDraft: '',
        contKey: '',
      };

      contBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this.board.actions.triggerDraftOrCopy(detailRec.contDraft, detailRec.contKey);
      });

      footerActions.append(cancelBtn, deleteBtn, contBtn);
      footer.append(meta, footerActions);
      wrap.append(chips, extras, qaStack, filesWrap, spawned, footer);
      return detailRec;
    }

    updateDetailChips(detailRec, job) {
      const { state, t } = this.board;

      const tr = t();
      const origin = job.origin_flow_id;
      const linked = origin && this.board.actions.topItem(origin)?.target === 'flow';
      const sig = JSON.stringify([job.readonly, job.worktree_name, state.lang, origin, linked]);
      if (detailRec.chipsSig === sig) return;
      detailRec.chipsSig = sig;
      detailRec.chips.textContent = '';
      // The model is already on the row above; the strip only adds what the row cannot show.
      if (job.readonly) detailRec.chips.appendChild(el('span', 'cospan-meta-chip', tr.readOnly));
      if (job.worktree_name) {
        const wt = el('span', 'cospan-meta-chip is-worktree cospan-mono');
        wt.title = job.workspace_root || job.worktree_name;
        wt.append(svgNode(VEC.branch), el('span', '', job.worktree_name));
        detailRec.chips.appendChild(wt);
      }
      if (origin) {
        const label = `${this.board.L().origin} · ${origin}`;
        const chip = el(linked ? 'button' : 'span', 'cospan-meta-chip is-session', label);
        chip.title = label;
        if (linked) {
          chip.type = 'button';
          chip.addEventListener('click', () => this.board.page.openPage(origin));
        }
        detailRec.chips.appendChild(chip);
      }
      detailRec.chips.hidden = detailRec.chips.children.length === 0;
    }

    jobActionText(job, action) {
      const { state, canInsert } = this.board;

      const trace = action === 'trace';
      // Only a single known primary workspace makes an unqualified command unambiguous.
      const cwd = job.workspace_root;
      const primary = state.pinned[0]?.workspace_root || state.workspace;
      const qualify = cwd && (cwd !== primary || state.pinned.length !== 1);
      if (canInsert()) {
        const where = qualify ? ` in workspace ${JSON.stringify(cwd)}` : '';
        if (trace) return `/cospan-flow Inspect trace for ${job.id}${where} `;
        const skill = job.shared_skill ? `delegate ${job.target}` : job.target || 'agy';
        return `/cospan-${skill} Continue task ${job.id}${where}: `;
      }
      const windows = /^(?:[a-z]:[\\/]|\\\\|\/\/)/iu.test(cwd || state.workspace);
      // PowerShell recognizes typographic apostrophes as string delimiters too.
      const literal = (text) =>
        windows
          ? "'" + text.replace(/['‘’‚‛]/gu, '$&$&') + "'"
          : "'" + text.replace(/'/gu, "'\\''") + "'";
      const id = /^[\w.-]+$/u.test(job.id) ? job.id : literal(job.id);
      const cmd = trace
        ? `cospan flow trace ${id} --markdown`
        : `cospan continue --id ${id} --prompt "..."`;
      if (!qualify) return cmd;
      return windows
        ? `Set-Location -LiteralPath ${literal(cwd)}; if ($?) { ${cmd} }`
        : `cd ${literal(cwd)} && ${cmd}`;
    }

    updateDetailFooter(detailRec, job, opts) {
      const { state, t, canDelete } = this.board;

      const tr = t();
      const canCancel = job.can_cancel || job.status === 'running';
      const nextMetaSig = JSON.stringify([job.id, Boolean(job.caller_match), state.lang]);
      if (detailRec.metaSig !== nextMetaSig) {
        detailRec.metaSig = nextMetaSig;
        detailRec.meta.textContent = '';
        if (job.caller_match) {
          detailRec.meta.appendChild(el('span', 'cospan-meta-chip is-session', tr.thisSession));
        }
        const idChip = el('span', 'cospan-id-chip cospan-mono', job.id);
        idChip.title = job.id;
        detailRec.meta.appendChild(idChip);
      }

      const showCancel = canCancel && !opts.inFlow;
      detailRec.cancelBtn.hidden = !showCancel;
      if (showCancel) {
        const isCanceling = state.canceling.has(job.id);
        const cancelLabel = isCanceling ? tr.cancelingBtn : tr.cancelBtn;
        const nextCancelSig = `${isCanceling}:${cancelLabel}`;
        if (detailRec.cancelSig !== nextCancelSig) {
          detailRec.cancelSig = nextCancelSig;
          detailRec.cancelBtn.disabled = isCanceling;
          detailRec.cancelBtn.textContent = '';
          if (!isCanceling) {
            const ic = el('span', 'fp-chip-icon is-stop');
            ic.appendChild(svgNode(VEC.stop));
            detailRec.cancelBtn.appendChild(ic);
          }
          detailRec.cancelBtn.appendChild(el('span', '', cancelLabel));
        }
      }

      const showDelete = !canCancel && !opts.inFlow && canDelete();
      detailRec.deleteBtn.hidden = !showDelete;
      if (showDelete) {
        const isDeleting = state.deleting.has(job.id);
        const confirming = state.deleteConfirm.has(job.id);
        const nextDeleteSig = `${isDeleting}:${confirming}:${state.lang}`;
        if (detailRec.deleteSig !== nextDeleteSig) {
          detailRec.deleteSig = nextDeleteSig;
          detailRec.deleteBtn.disabled = isDeleting;
          setClass(detailRec.deleteBtn, `cospan-delete-btn${confirming ? ' is-confirm' : ''}`);
          detailRec.deleteBtn.title = confirming ? tr.deleteConfirmTip : tr.deleteTip;
          detailRec.deleteBtn.setAttribute(
            'aria-label',
            confirming ? tr.deleteConfirm : tr.deleteBtn
          );
          detailRec.deleteBtn.textContent = '';
          if (isDeleting) {
            detailRec.deleteBtn.textContent = tr.deletingBtn;
          } else if (confirming) {
            detailRec.deleteBtn.textContent = tr.deleteConfirm;
          } else {
            detailRec.deleteBtn.appendChild(svgNode(VEC.trash));
          }
        }
      }

      this.updateContinueButton(detailRec, job, canCancel);
    }

    updateContinueButton(detailRec, job, canCancel) {
      const { state, t, canInsert } = this.board;
      const tr = t();
      detailRec.contBtn.hidden = canCancel;
      const insert = canInsert();
      const contKey = `cont:${job.id}`;
      const contCopied = state.copiedKeys.has(contKey);
      const contDraft = this.jobActionText(job, 'continue');
      const contLabel = insert ? tr.continueInsert : tr.continueCopy;
      const doneLabel = insert ? tr.insertedInline : tr.copiedInline;
      detailRec.contKey = contKey;
      detailRec.contDraft = contDraft;
      const nextContSig = JSON.stringify([contCopied, contLabel, doneLabel, contDraft]);
      if (detailRec.contSig !== nextContSig) {
        detailRec.contSig = nextContSig;
        detailRec.contBtn.dataset.copied = String(contCopied);
        detailRec.contBtn.title = contDraft;
        detailRec.contBtn.textContent = '';
        if (contCopied) {
          detailRec.contBtn.append(svgNode(CHECK_INLINE_SVG), el('span', '', doneLabel));
        } else {
          detailRec.contBtn.appendChild(el('span', '', contLabel));
        }
      }
    }

    relativeFile(file, root) {
      const f = String(file || '');
      for (const base of [root, root && `/private${root}`]) {
        if (base && f.startsWith(`${base}/`)) return f.slice(base.length + 1);
      }
      return f;
    }

    updateFilesBlock(detailRec, job, files) {
      const { state, t } = this.board;

      const tr = t();
      detailRec.filesWrap.hidden = files.length === 0;
      if (!files.length) return;
      const open = state.expandedBlocks.has(`files:${job.id}`);
      setText(detailRec.filesLabel, tr.filesTouched(files.length));
      detailRec.filesChev.dataset.open = String(open);
      detailRec.filesToggle.setAttribute('aria-expanded', String(open));
      detailRec.filesList.hidden = !open;
      const root = job.workspace_root || state.workspace || '';
      const sig = JSON.stringify([open, root, files.slice(0, 40)]);
      if (!open || detailRec.filesSig === sig) return;
      detailRec.filesSig = sig;
      detailRec.filesList.textContent = '';
      for (const f of files.slice(0, 40)) {
        const rel = this.relativeFile(f, root);
        const cut = rel.lastIndexOf('/');
        const row = el('div', 'cospan-file-row');
        row.title = f;
        if (cut > 0) row.appendChild(el('span', 'cospan-file-dir', rel.slice(0, cut + 1)));
        row.appendChild(el('span', 'cospan-file-name', rel.slice(cut + 1)));
        detailRec.filesList.appendChild(row);
      }
    }

    replyFor(job, detail, tr) {
      const { detailInflight } = this.board;
      const isRunning = job.status === 'running';
      const isEval = FV.roundOf(job.flow_stage)?.kind === 'eval';

      const latest = detail?.progress?.latest_text || job.latest_text;
      const finished =
        detail?.result_text ||
        latest ||
        detail?.log_tail ||
        (detailInflight.has(job.id) ? tr.loadingDetail : tr.noReplyYet);
      const rText = isRunning
        ? latest || tr.noReplyYet
        : isEval
          ? formatEvalReply(finished)
          : finished;
      const replyLabel = isRunning ? tr.liveLabel : isEval ? tr.verdictLabel : tr.replyLabel;

      return { rText, replyLabel };
    }

    updateDetailRecord(detailRec, job, opts = {}) {
      const { state, t } = this.board;
      const detail = state.details.get(job.id);
      this.updateDetailChips(detailRec, job);
      this.updateLiveStrip(detailRec.liveStrip, detailRec, job, detail);

      const qText = (detail && detail.prompt) || job.prompt_preview || job.id;
      const { rText, replyLabel } = this.replyFor(job, detail, t());
      this.updateQaCardRecord(detailRec.queryCard, qText);
      this.updateQaCardRecord(detailRec.replyCard, rText, replyLabel);

      const files = detail?.progress?.touched_files || job.touched_files || [];
      this.updateFilesBlock(detailRec, job, files);

      this.updateDetailFooter(detailRec, job, opts);
    }
  };
}
