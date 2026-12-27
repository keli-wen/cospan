/* global CospanUI, CospanFlowView */
{
  const FV = CospanFlowView;
  const hv = CospanFlowView.h;
  const { pixelIconMarkup, VEC, statusKey, statusMarkup, stageGlyphMarkup } = CospanUI.icons;
  const { formatClockDuration, shortModelLabel, liveLine } = CospanUI.format;
  CospanUI.Timeline = class {
    constructor(board) {
      this.board = board;
    }

    timeV(job, key) {
      return job.status === 'running' && job.started_at
        ? hv(
            'span',
            { key, class: 'cospan-time-tag is-live', data: { runningStart: job.started_at } },
            formatClockDuration(Date.now() - Date.parse(job.started_at))
          )
        : hv('span', { key, class: 'cospan-time-tag' }, formatClockDuration(job.elapsed_ms));
    }

    statusV(status, size) {
      return hv('span', { class: 'cospan-status', html: statusMarkup(status, size) });
    }

    chevV(open, dir) {
      return hv('span', {
        class: 'cospan-chevron',
        data: { dir, open: String(open) },
        html: VEC.chevron,
      });
    }

    pxV(target) {
      return hv('span', { class: 'px-slot', html: pixelIconMarkup(target || 'agy') });
    }

    noteV(text) {
      return hv('span', { class: 'fp-note' }, text);
    }

    rowStatus(job) {
      if (job.verdict === 'blocked') return 'attention';
      return job.status;
    }

    attemptsV(flowId, row, shown, label) {
      const { state, t, L } = this.board;

      if (row.attempts.length < 2) return null;
      return hv(
        'div',
        {
          key: 'attempts',
          class: 'fp-attempts',
          attrs: { role: 'group', 'aria-label': t().runsOf(label) },
        },
        row.attempts.map((x, i) =>
          hv(
            'button',
            {
              key: x.id,
              class: 'fp-attempt',
              attrs: { type: 'button', 'aria-pressed': String(x.id === shown.id) },
              onclick: () => {
                state.attemptSel.set(`${flowId}|${row.key}`, x.id);
                this.board.page.renderPage();
              },
            },
            hv('span', null, L().attemptN(i + 1)),
            statusKey(x.status) === 'error'
              ? hv('span', { class: 'fp-fail' }, t().failedTag)
              : null,
            x.status === 'running' ? this.statusV('running', 11) : null
          )
        )
      );
    }

    chainV(model, job) {
      const { t, L } = this.board;

      const hops = job.conversation_id ? model.sessions.get(job.conversation_id) || [] : [];
      if (hops.length < 2) return null;
      const lx = L();
      return hv(
        'div',
        { key: 'chain', class: 'fp-hops' },
        hv('span', { class: 'fp-hops-label' }, t().sameSession),
        hops.map((x, i) => [
          i
            ? hv(
                'span',
                { key: `a${i}`, class: 'fp-hop-arrow', attrs: { 'aria-hidden': 'true' } },
                '›'
              )
            : null,
          x.id === job.id
            ? hv(
                'span',
                { key: x.id, class: 'fp-hop is-current', attrs: { 'aria-current': 'true' } },
                FV.whereOf(x, lx)
              )
            : hv(
                'button',
                {
                  key: x.id,
                  class: 'fp-hop',
                  attrs: { type: 'button' },
                  onclick: () => this.board.page.revealRow(model.flow.id, this.rowKeyFor(model, x)),
                },
                FV.whereOf(x, lx)
              ),
        ])
      );
    }

    rowKeyFor(model, job) {
      if (job.traceOnly) return null;
      for (const tier of model.tiers) {
        for (const st of tier.stages) {
          const row = st.rows.find((r) => r.attempts.some((a) => a.id === job.id));
          if (row) return row.key;
        }
      }
      return null;
    }

    spawnedV(job) {
      const { t } = this.board;

      if (!job.spawned.length) return null;
      return hv(
        'div',
        { key: 'spawned', class: 'fp-spawned' },
        hv('div', { class: 'fp-sec-label' }, t().spawnedJobs),
        job.spawned.map((s) =>
          hv(
            'div',
            {
              key: s.id,
              class: 'fp-spawn',
              attrs: { title: `${s.prompt_preview || ''}\n${s.id}` },
            },
            this.pxV(s.target),
            hv('span', { class: 'fp-spawn-text' }, s.prompt_preview || s.id),
            this.timeV(s, 'time'),
            this.statusV(s.status)
          )
        )
      );
    }

    detailNodeFor(model, row, shown, label) {
      const { state, flowDetailRecs } = this.board;

      let rec = flowDetailRecs.get(shown.id);
      if (!rec) {
        rec = this.board.details.createDetailRecord(shown.id);
        flowDetailRecs.set(shown.id, rec);
        if (!state.details.has(shown.id)) void this.board.actions.loadDetail(shown.id, false);
      }
      this.board.details.updateDetailRecord(rec, shown, { inFlow: true });
      const extras = [
        this.attemptsV(model.flow.id, row, shown, label),
        this.chainV(model, shown),
      ].filter(Boolean);
      FV.patch(rec.extras, extras);
      rec.extras.hidden = extras.length === 0;
      const spawned = this.spawnedV(shown);
      FV.patch(rec.spawned, spawned ? [spawned] : []);
      rec.spawned.hidden = !spawned;
      state.pageDetailIds.add(shown.id);
      return rec.wrap;
    }

    sessionOpenIn(model, conv) {
      const { state } = this.board;

      const set = state.pageExp.get(model.flow.id);
      if (!set || !conv) return false;
      return (model.sessions.get(conv) || []).some((x) => set.has(this.rowKeyFor(model, x)));
    }

    jobRowV(model, row, opts = {}) {
      const { state, t, L } = this.board;

      const lx = L();
      const flowId = model.flow.id;
      const j = row.job;
      if (j.traceOnly) {
        return hv(
          'div',
          { key: j.id, class: 'fp-job' },
          hv(
            'div',
            { class: 'fp-row is-ghost', attrs: { title: j.summary } },
            hv('span', { class: 'px-slot', attrs: { 'aria-hidden': 'true' } }),
            hv(
              'span',
              { class: 'fp-line1' },
              hv('span', { class: 'fp-label' }, FV.jobLabel(j, lx))
            ),
            j.event
              ? null
              : hv(
                  'span',
                  { class: 'fp-side' },
                  j.verdict
                    ? hv(
                        'span',
                        { class: 'fp-verdict', data: { v: j.verdict } },
                        lx.verdict[j.verdict] || j.verdict
                      )
                    : this.noteV(lx.state[j.status]),
                  this.statusV(this.rowStatus(j))
                )
          )
        );
      }
      const open = this.board.page.expSet(flowId).has(row.key);
      const shown =
        row.attempts.find((x) => x.id === state.attemptSel.get(`${flowId}|${row.key}`)) || j;
      const label = opts.label || FV.jobLabel(j, lx);
      const running = j.status === 'running';
      const linked = !open && this.sessionOpenIn(model, j.conversation_id);
      const rowBtn = hv(
        'button',
        {
          key: 'row',
          class: 'fp-row',
          attrs: {
            type: 'button',
            'aria-expanded': String(open),
            title: `${FV.whereOf(j, lx)} · ${j.model || j.target}`,
          },
          onclick: () => this.board.page.toggleRow(flowId, row.key, shown.id),
        },
        this.pxV(j.target),
        hv(
          'span',
          { class: 'fp-line1' },
          hv('span', { class: 'fp-label' }, label),
          hv('span', { class: 'fp-model' }, shortModelLabel(j.model, j.effort)),
          row.attempts.length > 1 ? this.noteV(lx.attemptN(row.attempts.length)) : null,
          j.spawned.length ? this.noteV(lx.spawnedN(j.spawned.length)) : null
        ),
        hv(
          'span',
          { class: 'fp-side' },
          j.verdict
            ? hv(
                'span',
                { class: 'fp-verdict', data: { v: j.verdict } },
                lx.verdict[j.verdict] || j.verdict
              )
            : null,
          this.timeV(j, 'time'),
          this.statusV(this.rowStatus(j)),
          this.chevV(open, 'down')
        ),
        running && !open ? hv('span', { class: 'fp-live' }, liveLine(j, t())) : null
      );
      return hv(
        'div',
        {
          key: `job:${row.key}`,
          class: 'fp-job',
          data: { open: String(open), linked: linked ? 'true' : null, row: row.key },
        },
        rowBtn,
        open
          ? hv(
              'div',
              {
                key: 'detail',
                class: 'fp-detail',
                attrs: { role: 'region', 'aria-label': t().detailOf(FV.whereOf(j, lx)) },
              },
              { node: this.detailNodeFor(model, row, shown, label) }
            )
          : null
      );
    }

    ghostRowV(agent, label, opts = {}) {
      const { L } = this.board;

      const a = agent || {};
      return hv(
        'div',
        {
          key: `ghost:${opts.key || label}`,
          class: 'fp-job',
        },
        hv(
          'div',
          { class: 'fp-row is-ghost', attrs: { title: opts.note || L().state.predicted } },
          a.target
            ? this.pxV(a.target)
            : hv('span', { class: 'px-slot', attrs: { 'aria-hidden': 'true' } }),
          hv(
            'span',
            { class: 'fp-line1' },
            hv('span', { class: 'fp-label' }, label),
            hv('span', { class: 'fp-model' }, a.model ? shortModelLabel(a.model, a.effort) : '')
          ),
          hv('span', { class: 'fp-side' }, opts.note ? this.noteV(opts.note) : null)
        )
      );
    }

    parV(key, rows) {
      const { L } = this.board;
      return hv(
        'div',
        { key, class: 'fp-par', attrs: { role: 'group', 'aria-label': L().parallel } },
        rows
      );
    }

    orchRowsV(model, st) {
      const { L } = this.board;

      const lx = L();
      const roster = st.roster || [];
      const leadRow = st.rows.findLast((r) => r.job.role === 'lead');
      const eventRows = st.rows.filter((r) => r.job.event).map((r) => this.jobRowV(model, r));
      const order = (r) => {
        const i = roster.findIndex((w) => w.name === r.job.role);
        return i < 0 ? roster.length : i;
      };
      // Roster order first, so rows never trade places when start times tie.
      const workerRows = st.rows.filter((r) => r.job.worker).sort((a, b) => order(a) - order(b));
      const names = new Set(workerRows.map((r) => r.job.role));
      const note = st.state === 'running' ? lx.notDispatched : lx.neverDispatched;
      const ghosts =
        st.state === 'predicted' || st.state === 'skipped'
          ? roster.map((w) => this.ghostRowV(w.agent, w.name, { key: `w:${w.name}` }))
          : roster
              .filter((w) => !names.has(w.name))
              .map((w) => this.ghostRowV(w.agent, w.name, { key: `w:${w.name}`, note }));
      const roleCounts = new Map();
      for (const r of workerRows) roleCounts.set(r.job.role, (roleCounts.get(r.job.role) || 0) + 1);
      const roleSeen = new Map();
      const activeWorkers = workerRows.map((r) => {
        if ((roleCounts.get(r.job.role) || 1) <= 1) return this.jobRowV(model, r);
        const idx = (roleSeen.get(r.job.role) || 0) + 1;
        roleSeen.set(r.job.role, idx);
        return this.jobRowV(model, r, { label: `${r.job.role} #${idx}` });
      });
      const workers = [...activeWorkers, ...ghosts];
      return [
        ...eventRows,
        leadRow ? this.jobRowV(model, leadRow) : this.ghostRowV(st.lead, lx.lead),
        workers.length ? this.parV('workers', workers) : null,
      ];
    }

    synthRowsV(model, st) {
      const { L } = this.board;

      const lx = L();
      const analystRows = st.rows.filter((r) => !r.job.event && r.job.role !== 'synthesizer');
      const eventRows = st.rows.filter((r) => r.job.event).map((r) => this.jobRowV(model, r));
      const synthRow = st.rows.findLast((r) => r.job.role === 'synthesizer');
      const planned = st.analysts || [];
      const analysts = analystRows.map((r, i) =>
        this.jobRowV(model, r, { label: lx.analystN(i + 1) })
      );
      for (let i = analystRows.length; i < planned.length; i += 1) {
        analysts.push(this.ghostRowV(planned[i], lx.analystN(i + 1)));
      }
      return [
        ...eventRows,
        analysts.length ? this.parV('analysts', analysts) : null,
        synthRow ? this.jobRowV(model, synthRow) : this.ghostRowV(st.synthesizer, lx.synthesizer),
      ];
    }

    // The round that must come next in a live refine loop: a fix is always rechecked, and a
    // "revise" verdict under the cap is always fixed. Showing it early means the real row takes
    // over an existing slot instead of pushing everything below it down.
    nextRoundV(model, st) {
      const { L } = this.board;

      const lx = L();
      const last = st.rows.findLast((r) => !r.job.event)?.job || null;
      const r = last && FV.roundOf(last.stage);
      if (!r || model.flow.status !== 'running') return null;
      const lastOf = (kind) =>
        [...st.rows].reverse().find((x) => FV.roundOf(x.job.stage)?.kind === kind)?.job;
      const asAgent = (j) => j && { target: j.target, model: j.model, effort: j.effort };
      const key = `${st.name}:next`;
      if (r.kind === 'fix') {
        return this.ghostRowV(asAgent(lastOf('eval')) || st.evaluator, lx.recheckN(r.n), { key });
      }
      const max = Number.isFinite(st.max) ? st.max : 2;
      if (last.status === 'running' || last.verdict !== 'revise' || r.n >= max) return null;
      const fixer = asAgent(lastOf('fix')) || FV.sessionOriginAgent(model, st.from) || st.fixer;
      return this.ghostRowV(fixer, lx.fixN(r.n + 1), { key });
    }

    stageRowsV(model, st) {
      const { L } = this.board;

      const lx = L();
      if (st.kind === 'refine') {
        return st.rows.length
          ? [...st.rows.map((r) => this.jobRowV(model, r)), this.nextRoundV(model, st)]
          : [this.ghostRowV(st.evaluator, lx.initialCheck)];
      }
      if (st.kind === 'orchestrate') return this.orchRowsV(model, st);
      if (st.kind === 'synthesize') return this.synthRowsV(model, st);
      if (!st.rows.length) {
        const agent =
          (st.kind === 'continue' ? FV.sessionOriginAgent(model, st.from) : null) ||
          st.agent ||
          null;
        const label =
          st.kind === 'continue'
            ? lx.continueLabel
            : lx.roles[agent && agent.role] || (agent && agent.role) || st.name;
        return [this.ghostRowV(agent, label)];
      }
      return st.rows.map((r) => this.jobRowV(model, r));
    }

    stageCls(s) {
      if (s === 'predicted') return 'fp-stage is-ghost';
      if (s === 'skipped') return 'fp-stage is-skipped';
      return 'fp-stage';
    }

    stageSideV(s) {
      const { L } = this.board;
      return s === 'predicted'
        ? hv('span', { class: 'fp-sside' }, L().predicted)
        : s === 'skipped'
          ? hv('span', { class: 'fp-sside' }, L().skipped)
          : null;
    }

    stageV(model, st, pending) {
      const { L } = this.board;

      const summary = FV.stageSummary(model, st, L());
      return hv(
        'li',
        {
          key: `stage:${st.name}`,
          class: this.stageCls(st.state),
          data: { next: pending ? 'pending' : null, state: st.state },
        },
        hv('span', {
          class: 'fp-glyph',
          attrs: { role: 'img', 'aria-label': L().state[st.state] || st.state },
          html: stageGlyphMarkup(st.state),
        }),
        hv(
          'div',
          { class: 'fp-shead' },
          hv('span', { class: 'fp-sname' }, st.name),
          hv(
            'span',
            { class: 'fp-ssum' },
            st.kind === 'continue' && summary
              ? [hv('span', { class: 'fp-ssum-icon', html: VEC.cont }), hv('span', null, summary)]
              : summary
          ),
          this.stageSideV(st.state)
        ),
        st.state === 'skipped' ? null : hv('div', { class: 'fp-jobs' }, this.stageRowsV(model, st))
      );
    }

    // Promise.all: stages that start together share one bracket.
    parallelTierV(model, tier, pending) {
      const { state, L } = this.board;

      const rows = tier.stages.map((s) => {
        if (s.kind === 'run' && s.rows.length <= 1) {
          const row = s.rows[0];
          if (row) return this.jobRowV(model, row, { label: s.name });
          return this.ghostRowV(s.agent, s.name);
        }
        return hv('div', { key: `sub:${s.name}`, class: 'fp-subrows' }, this.stageRowsV(model, s));
      });
      const name = tier.stages.map((s) => s.name).join(state.lang === 'zh' ? '、' : ', ');
      return hv(
        'li',
        {
          key: `tier:${name}`,
          class: this.stageCls(tier.state),
          data: { next: pending ? 'pending' : null },
        },
        hv('span', {
          class: 'fp-glyph',
          attrs: { role: 'img', 'aria-label': L().state[tier.state] || tier.state },
          html: stageGlyphMarkup(tier.state),
        }),
        hv(
          'div',
          { class: 'fp-shead' },
          hv('span', { class: 'fp-sname' }, name),
          hv('span', { class: 'fp-ssum' }, L().parallel),
          this.stageSideV(tier.state)
        ),
        tier.state === 'skipped' ? null : hv('div', { class: 'fp-jobs' }, this.parV('par', rows))
      );
    }

    stagesV(model) {
      const { t } = this.board;

      const tiers = model.tiers;
      return hv(
        'ol',
        { key: 'stages', class: 'fp-stages', attrs: { 'aria-label': t().stagesOf(model.name) } },
        tiers.map((tier, i) => {
          const next = tiers[i + 1];
          const pending = Boolean(next) && (next.state === 'predicted' || next.state === 'skipped');
          return tier.stages.length > 1
            ? this.parallelTierV(model, tier, pending)
            : this.stageV(model, tier.stages[0], pending);
        })
      );
    }
  };
}
