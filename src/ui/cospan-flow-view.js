/* global document */
// Flow page support for cospan-board.js: a keyed DOM patcher (reuses nodes so polling never
// rebuilds, refocuses, or re-scrolls anything) plus the pure flow view-model and its strings.
const CospanFlowView = (function () {
  // ───────────── keyed patcher ─────────────
  // vnode: { tag, key, cls, attrs, data, text | html | kids | node, on }
  // `node` mounts an existing element as-is (used for the shared job detail component).
  function h(tag, props, ...rest) {
    const p = props || {};
    const flat = rest.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false);
    const v = {
      tag,
      key: p.key === undefined ? null : String(p.key),
      cls: p.class || '',
      attrs: p.attrs || null,
      data: p.data || null,
      on: p.onclick || null,
      html: p.html,
      node: p.node || null,
    };
    if (v.html === undefined && !v.node) {
      if (flat.every((k) => typeof k === 'string' || typeof k === 'number')) {
        v.text = flat.join('');
      } else {
        v.kids = flat.map((k) => (typeof k === 'object' ? k : h('span', null, String(k))));
      }
    }
    return v;
  }

  function setAttrs(node, next) {
    const prev = node.__va || {};
    const nextAttrs = next || {};
    for (const [k, val] of Object.entries(nextAttrs)) {
      if (val === null || val === undefined || val === false) continue;
      const s = val === true ? '' : String(val);
      if (prev[k] !== s) node.setAttribute(k, s);
    }
    for (const k of Object.keys(prev)) {
      const val = nextAttrs[k];
      if ((val === null || val === undefined || val === false) && node.removeAttribute) {
        node.removeAttribute(k);
      }
    }
    const stored = {};
    for (const [k, val] of Object.entries(nextAttrs)) {
      if (val !== null && val !== undefined && val !== false)
        stored[k] = val === true ? '' : String(val);
    }
    node.__va = stored;
  }

  function setData(node, next) {
    const prev = node.__vd || {};
    const stored = {};
    for (const [k, val] of Object.entries(next || {})) {
      if (val === null || val === undefined) continue;
      stored[k] = String(val);
      if (prev[k] !== stored[k]) node.dataset[k] = stored[k];
    }
    for (const k of Object.keys(prev)) if (!(k in stored)) delete node.dataset[k];
    node.__vd = stored;
  }

  function setContent(node, v) {
    if (v.html !== undefined) {
      if (node.__vhtml !== v.html) {
        node.innerHTML = v.html;
        node.__vhtml = v.html;
      }
      return;
    }
    if (v.text !== undefined) {
      if (node.__vt !== v.text) {
        node.textContent = v.text;
        node.__vt = v.text;
      }
      return;
    }
    if (node.__vt !== undefined || node.__vhtml !== undefined) {
      node.textContent = '';
      node.__vt = undefined;
      node.__vhtml = undefined;
    }
    patchChildren(node, v.kids || []);
  }

  function updateNode(node, v) {
    if (node.__vc !== v.cls) {
      node.className = v.cls;
      node.__vc = v.cls;
    }
    setAttrs(node, v.attrs);
    setData(node, v.data);
    node.__vh = v.on;
    setContent(node, v);
  }

  function createNode(v, key) {
    const node = document.createElement(v.tag);
    node.__vtag = v.tag;
    node.__vk = key;
    node.addEventListener('click', (ev) => {
      if (typeof node.__vh === 'function') node.__vh(ev);
    });
    updateNode(node, v);
    return node;
  }

  function patchChildren(parent, vkids) {
    const pool = new Map();
    for (const child of Array.from(parent.children || [])) {
      if (child.__vk !== undefined) pool.set(child.__vk, child);
    }
    const keep = new Set();
    let cursor = parent.firstElementChild;
    vkids.forEach((v, i) => {
      let node;
      if (v.node) node = v.node;
      else {
        const key = v.key !== null ? `k:${v.key}` : `i:${i}:${v.tag}`;
        node = pool.get(key);
        if (!node || node.__vtag !== v.tag || keep.has(node)) node = createNode(v, key);
        else updateNode(node, v);
      }
      keep.add(node);
      if (node !== cursor) parent.insertBefore(node, cursor);
      else cursor = cursor.nextElementSibling;
    });
    for (const child of Array.from(parent.children || [])) {
      if (!keep.has(child)) child.remove();
    }
  }

  // ───────────── strings ─────────────
  const STRINGS = {
    zh: {
      backTip: '返回委派任务（Esc）',
      initialCheck: '初检',
      fixN: (n) => `修复 ${n}`,
      recheckN: (n) => `复检 ${n}`,
      lead: '主控',
      synthesizer: '汇总',
      analystN: (n) => `分析 ${n}`,
      continueLabel: '续接',
      roles: {
        coder: '编码',
        reviewer: '评审',
        simplifier: '精简',
        lead: '主控',
        synthesizer: '汇总',
        planner: '规划',
      },
      where: (stage, label) => `${stage} ${label}`,
      verdict: { pass: '通过', revise: '需修改', blocked: '阻塞' },
      state: {
        done: '已完成',
        running: '正在跑',
        predicted: '预测，还没跑到',
        skipped: '未执行',
        blocked: '阻塞',
        attention: '待处理',
        error: '失败',
        canceled: '已停止',
      },
      predicted: '预测',
      skipped: '未执行',
      parallel: '同时运行',
      attemptN: (n) => `第 ${n} 次`,
      spawnedN: (n) => `派出 ${n} 个`,
      notDispatched: '还没派发',
      neverDispatched: '没有派发',
      maxFix: (n) => `最多 ${n} 轮修复`,
      refineInitial: (n) => `初检，最多 ${n} 轮修复`,
      refineRound: (r, n) => `第 ${r} 轮，最多 ${n} 轮`,
      refineBlocked: (r) => (r === 0 ? '初检阻塞' : `第 ${r} 轮阻塞`),
      refinePass: (r) => (r === 0 ? '初检通过' : `修了 ${r} 轮后通过`),
      refineExhausted: (n) => `${n} 轮用完，仍需修改`,
      orchPlan: (n) => `主控派发 ${n} 个 worker`,
      orchDispatching: '主控在派发',
      orchWorkersRunning: (n) => (n > 1 ? `${n} 个 worker 同时在跑` : '1 个 worker 在跑'),
      orchMerging: '主控在汇总',
      orchDone: (n, retried) => `${n} 个 worker${retried ? `，${retried} 个重跑过` : ''}`,
      synthRunning: (n) => `${n} 个分析同时在跑`,
      synthMerging: '在汇总',
      synthDone: (n) => `${n} 个分析后汇总`,
      continueFrom: (src) => `续接 ${src} 的会话`,
      posRunning: (w) => `正在 ${w}`,
      posStages: (n) => `${n} 个阶段同时在跑`,
      posStarting: '正在启动',
      posAfter: (w) => `${w} 已完成`,
      posBlocked: (w) => `在 ${w} 阻塞`,
      posDone: (d) => `已完成，用时 ${d}`,
      posError: '执行失败',
      posCanceled: '已停止',
      unknownFlow: 'flow 记录缺失',
    },
    en: {
      backTip: 'Back to tasks (Esc)',
      initialCheck: 'Initial check',
      fixN: (n) => `Fix ${n}`,
      recheckN: (n) => `Recheck ${n}`,
      lead: 'Lead',
      synthesizer: 'Synthesize',
      analystN: (n) => `Analyst ${n}`,
      continueLabel: 'Continue',
      roles: {},
      where: (stage, label) => `${stage} · ${label}`,
      verdict: { pass: 'Pass', revise: 'Revise', blocked: 'Blocked' },
      state: {
        done: 'Done',
        running: 'Running',
        predicted: 'Predicted, not reached yet',
        skipped: 'Not run',
        blocked: 'Blocked',
        attention: 'Needs attention',
        error: 'Failed',
        canceled: 'Stopped',
      },
      predicted: 'predicted',
      skipped: 'not run',
      parallel: 'in parallel',
      attemptN: (n) => `attempt ${n}`,
      spawnedN: (n) => `spawned ${n}`,
      notDispatched: 'not dispatched yet',
      neverDispatched: 'not dispatched',
      maxFix: (n) => `up to ${n} fix round${n === 1 ? '' : 's'}`,
      refineInitial: (n) => `initial check, up to ${n} fix round${n === 1 ? '' : 's'}`,
      refineRound: (r, n) => `round ${r} of ${n}`,
      refineBlocked: (r) => (r === 0 ? 'blocked at initial check' : `blocked in round ${r}`),
      refinePass: (r) =>
        r === 0 ? 'passed initial check' : `passed after ${r} fix round${r === 1 ? '' : 's'}`,
      refineExhausted: (n) => `${n} round${n === 1 ? '' : 's'} used, still needs changes`,
      orchPlan: (n) => `lead dispatches ${n} worker${n === 1 ? '' : 's'}`,
      orchDispatching: 'lead is dispatching',
      orchWorkersRunning: (n) => (n > 1 ? `${n} workers running` : '1 worker running'),
      orchMerging: 'lead is merging',
      orchDone: (n, retried) =>
        `${n} worker${n === 1 ? '' : 's'}${retried ? `, ${retried} retried` : ''}`,
      synthRunning: (n) => `${n} analysts running`,
      synthMerging: 'synthesizing',
      synthDone: (n) => `${n} analysts, then synthesis`,
      continueFrom: (src) => `continues the ${src} session`,
      posRunning: (w) => `running ${w}`,
      posStages: (n) => `${n} stages running`,
      posStarting: 'starting',
      posAfter: (w) => `${w} done`,
      posBlocked: (w) => `blocked at ${w}`,
      posDone: (d) => `done in ${d}`,
      posError: 'failed',
      posCanceled: 'stopped',
      unknownFlow: 'flow record missing',
    },
  };

  // ───────────── grouping: flow children live only under their flow ─────────────
  const startMs = (j) => Date.parse((j && j.started_at) || '') || 0;
  const byStart = (a, b) => startMs(a) - startMs(b) || String(a.id).localeCompare(String(b.id));
  const byStartDesc = (a, b) => startMs(b) - startMs(a) || String(b.id).localeCompare(String(a.id));
  const isRunning = (j) => j && j.status === 'running';

  function placeholderFlow(flowId, kids) {
    const sorted = [...kids].sort(byStart);
    const running = kids.some(isRunning);
    const firstStart = sorted[0] ? startMs(sorted[0]) : 0;
    const lastEnd = Math.max(...kids.map((k) => Date.parse(k.finished_at || '') || 0));
    return {
      id: flowId,
      target: 'flow',
      placeholder: true,
      status: running ? 'running' : 'done',
      model: null,
      started_at: sorted[0] ? sorted[0].started_at : null,
      finished_at: running || !lastEnd ? null : new Date(lastEnd).toISOString(),
      elapsed_ms: !running && firstStart && lastEnd ? Math.max(0, lastEnd - firstStart) : 0,
      prompt_preview: '',
      caller_match: kids.some((k) => k.caller_match),
      worktree_name: sorted[0] ? sorted[0].worktree_name : null,
      workspace_root: sorted[0] ? sorted[0].workspace_root : null,
    };
  }

  // Top level = flows + standalone jobs, newest first and never re-sorted by status
  // (a job finishing must not make rows jump).
  function groupBoardJobs(jobs) {
    const flows = new Set();
    for (const j of jobs) if (j.target === 'flow') flows.add(j.id);
    const kidsByFlow = new Map();
    const top = [];
    for (const j of jobs) {
      if (j.target === 'flow' || !j.flow_id || j.flow_id === j.id) {
        top.push(j);
        continue;
      }
      if (!kidsByFlow.has(j.flow_id)) kidsByFlow.set(j.flow_id, []);
      kidsByFlow.get(j.flow_id).push(j);
    }
    for (const [flowId, kids] of kidsByFlow) {
      if (!flows.has(flowId)) top.push(placeholderFlow(flowId, kids));
    }
    top.sort(byStartDesc);
    return { top, kidsByFlow };
  }

  // ───────────── flow view-model ─────────────
  function stageBase(stage) {
    const s = String(stage || '');
    const i = s.indexOf(':');
    return i === -1 ? s : s.slice(0, i);
  }

  function roundOf(stage) {
    const m = /:(eval|fix)(\d+)$/u.exec(String(stage || ''));
    return m ? { kind: m[1], n: Number(m[2]) } : null;
  }

  function analystN(role) {
    const m = /^analyst-(\d+)$/u.exec(String(role || ''));
    return m ? Number(m[1]) : null;
  }

  function nearestMember(job, byId, members) {
    let cur = job;
    for (let guard = 0; guard < 8 && cur; guard += 1) {
      const parent = byId.get(cur.parent_job_id);
      if (!parent) return null;
      if (members.has(parent.id)) return parent;
      cur = parent;
    }
    return null;
  }

  function annotateJobs(flow, kids, graph) {
    const steps = (graph && graph.steps) || [];
    const stepByJob = new Map(steps.filter((s) => s.job_id).map((s) => [s.job_id, s]));
    const jobs = kids.map((k) => {
      const step = stepByJob.get(k.id);
      return {
        ...k,
        stage: k.flow_stage || 'agent',
        role: k.flow_role || null,
        verdict: (step && step.verdict) || null,
        summary: (step && step.summary) || '',
        spawned: [],
      };
    });
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const isSpawned = (j) => !j.flow_stage && j.parent_job_id && j.parent_job_id !== flow.id;
    const members = new Map(jobs.filter((j) => !isSpawned(j)).map((j) => [j.id, j]));
    for (const j of jobs) {
      if (!isSpawned(j)) continue;
      const owner = nearestMember(j, byId, members);
      if (owner) owner.spawned.push(j);
      else members.set(j.id, j);
    }
    const list = [...members.values()].sort(byStart);
    for (const j of list) {
      j.spawned.sort(byStart);
      j.worker = Boolean(
        j.parent_job_id && j.parent_job_id !== flow.id && members.has(j.parent_job_id)
      );
    }
    return list;
  }

  // A blocked flow without trace verdicts yet: the last evaluation is the one that blocked.
  function guessBlocked(flow, jobs) {
    if (flow.status !== 'attention' || jobs.some((j) => j.verdict === 'blocked')) return;
    const evals = jobs.filter((j) => roundOf(j.stage)?.kind === 'eval' && !isRunning(j));
    if (evals.length) evals[evals.length - 1].verdict = 'blocked';
  }

  function inferKind(stageJobs) {
    if (stageJobs.some((j) => roundOf(j.stage))) return 'refine';
    if (stageJobs.some((j) => j.role === 'lead' || j.worker)) return 'orchestrate';
    if (stageJobs.some((j) => j.role === 'synthesizer' || analystN(j.role))) return 'synthesize';
    return 'run';
  }

  function observedStages(jobs) {
    const map = new Map();
    for (const j of jobs) {
      const name = stageBase(j.stage);
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(j);
    }
    return map;
  }

  // Without a plan: stages whose first job started within 3s of each other ran in parallel.
  function inferTiers(observed) {
    const names = [...observed.keys()];
    const tiers = [];
    let last = null;
    for (const name of names) {
      const jobs = observed.get(name);
      const first = startMs(jobs[0]);
      const kind = inferKind(jobs);
      const stage = { name, kind, unplanned: true };
      const lastFirst = last ? startMs(observed.get(last.stages[0].name)[0]) : null;
      const together = last && kind === 'run' && last.allRun && Math.abs(first - lastFirst) < 3000;
      if (together) last.stages.push(stage);
      else {
        last = { stages: [stage], allRun: kind === 'run' };
        tiers.push(last);
      }
    }
    return tiers.map((t) => t.stages);
  }

  function mergePlan(plan, observed) {
    const tiers = plan.map((tier) => tier.map((ps) => ({ ...ps })));
    const planned = new Set(tiers.flat().map((s) => s.name));
    for (const [name, jobs] of observed) {
      if (planned.has(name)) continue;
      const first = startMs(jobs[0]);
      const stage = { name, kind: inferKind(jobs), unplanned: true };
      let at = tiers.length;
      for (let i = tiers.length - 1; i >= 0; i -= 1) {
        const seen = tiers[i].some((s) => observed.has(s.name));
        if (
          seen &&
          tiers[i].every((s) => !observed.has(s.name) || startMs(observed.get(s.name)[0]) <= first)
        ) {
          at = i + 1;
          break;
        }
      }
      tiers.splice(at, 0, [stage]);
    }
    return tiers;
  }

  const endMs = (j) => Date.parse((j && j.finished_at) || '') || 0;
  const RETRYABLE_END = new Set(['error', 'crashed', 'canceled', 'attention']);
  const baseRowKeyOf = (j) =>
    j.worker ? `w:${stageBase(j.stage)}|${j.role}` : `${j.stage}|${j.role || ''}`;

  // Only fold jobs sharing (stage, role) into attempts when they chained or retried sequentially:
  // explicit continuation/restart (e.g. schema self-repair) or a worker retry after a failed run.
  // Concurrent instances of the same worker template stay distinct rows so errors never vanish.
  function canMergeAttempt(prev, next) {
    if (next.continued_from === prev.id || next.restarted_from === prev.id) return true;
    if (!next.worker || !RETRYABLE_END.has(prev.status)) return false;
    const prevEnd = endMs(prev);
    const nextStart = startMs(next);
    return prevEnd > 0 && nextStart >= prevEnd;
  }

  function groupRows(stageJobs) {
    const rows = [];
    const byBase = new Map();
    for (const j of stageJobs) {
      const base = baseRowKeyOf(j);
      const list = byBase.get(base) || [];
      const target = [...list]
        .reverse()
        .find((r) => canMergeAttempt(r.attempts[r.attempts.length - 1], j));
      if (target) {
        target.attempts.push(j);
      } else {
        const key = list.length === 0 ? base : `${base}#${j.id}`;
        const row = { key, attempts: [j] };
        rows.push(row);
        list.push(row);
        byBase.set(base, list);
      }
    }
    for (const row of rows) row.job = row.attempts[row.attempts.length - 1];
    return rows;
  }

  function stageState(stageJobs, ended) {
    if (!stageJobs.length) return ended ? 'skipped' : 'predicted';
    if (stageJobs.some(isRunning)) return 'running';
    if (stageJobs.some((j) => j.verdict === 'blocked' || j.status === 'attention'))
      return 'blocked';
    const finals = groupRows(stageJobs).map((r) => r.job);
    if (finals.some((j) => j.status === 'error' || j.status === 'crashed')) return 'error';
    if (finals.some((j) => j.status === 'canceled')) return 'canceled';
    return 'done';
  }

  function tierState(stages) {
    const states = stages.map((s) => s.state);
    if (states.length === 1) return states[0];
    for (const k of ['running', 'blocked', 'error', 'canceled']) if (states.includes(k)) return k;
    if (states.every((s) => s === 'predicted')) return 'predicted';
    if (states.every((s) => s === 'skipped')) return 'skipped';
    return 'done';
  }

  function buildFlowModel(flow, kids, graph) {
    const jobs = annotateJobs(flow, kids || [], graph);
    guessBlocked(flow, jobs);
    const observed = observedStages(jobs);
    const plan = graph && Array.isArray(graph.plan) && graph.plan.length ? graph.plan : null;
    const rawTiers = plan ? mergePlan(plan, observed) : inferTiers(observed);
    const ended = !isRunning(flow);
    const tiers = rawTiers.map((tier) => {
      const stages = tier.map((ps) => {
        const stageJobs = observed.get(ps.name) || [];
        const kind = ps.kind || inferKind(stageJobs);
        for (const j of stageJobs) j.kind = kind;
        return {
          ...ps,
          kind,
          jobs: stageJobs,
          rows: groupRows(stageJobs),
          state: stageState(stageJobs, ended),
        };
      });
      return { stages, state: tierState(stages) };
    });
    const sessions = new Map();
    for (const j of jobs) {
      if (!j.conversation_id) continue;
      if (!sessions.has(j.conversation_id)) sessions.set(j.conversation_id, []);
      sessions.get(j.conversation_id).push(j);
    }
    return {
      flow,
      name: (graph && graph.name) || flow.model || 'flow',
      jobs,
      tiers,
      ended,
      sessions,
      blocked: jobs.find((j) => j.verdict === 'blocked') || null,
    };
  }

  // ───────────── wording ─────────────
  function jobLabel(j, L) {
    const r = roundOf(j.stage);
    if (r) return r.kind === 'fix' ? L.fixN(r.n) : r.n === 0 ? L.initialCheck : L.recheckN(r.n);
    if (j.worker) return j.role;
    if (j.role === 'lead') return L.lead;
    if (j.role === 'synthesizer') return L.synthesizer;
    const n = analystN(j.role);
    if (n) return L.analystN(n);
    if (j.kind === 'continue') return L.continueLabel;
    return L.roles[j.role] || j.role || j.target || 'agent';
  }

  const whereOf = (j, L) => L.where(stageBase(j.stage), jobLabel(j, L));

  function refineSummary(st, L) {
    const max = Number.isInteger(st.max) ? st.max : null;
    if (st.state === 'predicted' || st.state === 'skipped')
      return max !== null ? L.maxFix(max) : '';
    const last = st.jobs[st.jobs.length - 1];
    const round = (roundOf(last.stage) || { n: 0 }).n;
    if (st.state === 'running') {
      if (max === null) return '';
      return round === 0 ? L.refineInitial(max) : L.refineRound(round, max);
    }
    if (st.state === 'blocked') return L.refineBlocked(round);
    if (last.verdict === 'pass') return L.refinePass(round);
    if (last.verdict === 'revise' && max !== null) return L.refineExhausted(max);
    return '';
  }

  function orchSummary(st, L) {
    const roster = st.roster || [];
    if (st.state === 'predicted' || st.state === 'skipped')
      return roster.length ? L.orchPlan(roster.length) : '';
    const lead = st.jobs.find((j) => j.role === 'lead');
    const workerRows = (st.rows || []).filter((r) => r.job.worker);
    const runningW = workerRows.filter((r) => isRunning(r.job)).length;
    if (st.state === 'running') {
      if (!workerRows.length) return L.orchDispatching;
      if (runningW) return L.orchWorkersRunning(runningW);
      if (lead && isRunning(lead)) return L.orchMerging;
    }
    const retried = workerRows.filter((r) => r.attempts.length > 1).length;
    return L.orchDone(workerRows.length, retried);
  }

  function synthSummary(st, L) {
    const n =
      (st.analysts && st.analysts.length) || st.jobs.filter((j) => j.role !== 'synthesizer').length;
    if (st.state === 'running') {
      const sj = st.jobs.find((j) => j.role === 'synthesizer');
      return sj && isRunning(sj) ? L.synthMerging : L.synthRunning(n);
    }
    return L.synthDone(n);
  }

  function stageSummary(model, st, L) {
    if (st.kind === 'refine') return refineSummary(st, L);
    if (st.kind === 'orchestrate') return orchSummary(st, L);
    if (st.kind === 'synthesize') return synthSummary(st, L);
    if (st.kind === 'continue' && st.from) {
      const src = model.tiers.flatMap((t) => t.stages).find((s) => s.name === st.from);
      const role = src && src.agent && src.agent.role;
      return L.continueFrom(role ? `${st.from} ${L.roles[role] || role}` : st.from);
    }
    return '';
  }

  // One short phrase for the list row: where the flow is right now.
  function flowPosition(model, L, durText) {
    const flow = model.flow;
    if (isRunning(flow)) {
      const run = model.jobs.filter(isRunning);
      const runningWorkers = run.filter((j) => j.worker);
      if (runningWorkers.length > 1) return { text: L.orchWorkersRunning(runningWorkers.length) };
      if (runningWorkers.length === 1) {
        return { text: L.posRunning(whereOf(runningWorkers[0], L)) };
      }
      const analysts = run.filter((j) => j.kind === 'synthesize' && j.role !== 'synthesizer');
      if (analysts.length > 1) return { text: L.synthRunning(analysts.length) };
      const stages = new Set(run.map((j) => stageBase(j.stage)));
      if (stages.size > 1) return { text: L.posStages(stages.size) };
      if (run.length) return { text: L.posRunning(whereOf(run[run.length - 1], L)) };
      const last = model.jobs[model.jobs.length - 1];
      return { text: last ? L.posAfter(whereOf(last, L)) : L.posStarting };
    }
    if (model.blocked) return { text: L.posBlocked(whereOf(model.blocked, L)), alert: true };
    if (flow.status === 'error' || flow.status === 'crashed')
      return { text: L.posError, alert: true };
    if (flow.status === 'canceled') return { text: L.posCanceled };
    if (flow.status === 'attention') return { text: L.state.blocked, alert: true };
    return { text: L.posDone(durText), dur: durText };
  }

  return {
    h,
    patch: patchChildren,
    STRINGS,
    groupBoardJobs,
    buildFlowModel,
    flowPosition,
    stageSummary,
    jobLabel,
    whereOf,
    stageBase,
    roundOf,
  };
})();

if (typeof globalThis !== 'undefined') {
  globalThis.CospanFlowView = CospanFlowView;
}
