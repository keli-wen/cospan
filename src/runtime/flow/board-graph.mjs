// Bounded, never-throwing flow graph for the sidebar flow page: trace verdicts plus a static
// token scan of the flow source that predicts stages not reached yet (no AST dependency).
import fs from 'node:fs';
import path from 'node:path';
import { listActiveTargetIds } from '../targets/catalog.mjs';
import { readTextRetry } from '../jobs/state-lock.mjs';
import {
  identOf,
  isId,
  isP,
  literalOf,
  matchClose,
  MAX_FLOW_SOURCE_BYTES,
  parseFlowMetaFromTokens,
  readObjectEntries,
  splitTopLevel,
  splitTopLevelOp,
  stripParens,
  tokenizeFlowSource,
} from './static-parse.mjs';
import { supersededStepIndices } from './trace-render.mjs';

export { tokenizeFlowSource };

const MAX_TRACE_STEPS = 120;
const MAX_PLAN_STAGES = 24;
const MAX_ROSTER = 12;
const SUMMARY_MAX_CHARS = 280;
const PLAN_CACHE_LIMIT = 64;
const KNOWN_TARGETS = new Set(listActiveTargetIds());
const ABSENT_VALUE = Symbol('absent');
const FALLBACK_OPS = new Set(['||', '??']);
const CONCAT_OPS = new Set(['+']);
const DEFAULT_STAGE = {
  run: 'agent',
  continue: 'agent',
  refine: 'refine',
  orchestrate: 'orchestrate',
  synthesize: 'synthesize',
};
const planCache = new Map();

// --- param-aware expression evaluator ---

function isEnvLookup(tokens, [s, e]) {
  const isBase =
    isId(tokens[s], 'process') && isP(tokens[s + 1], '.') && isId(tokens[s + 2], 'env');
  if (!isBase) return false;
  if (e - s === 5) return isP(tokens[s + 3], '.') && isId(tokens[s + 4]);
  return (
    e - s === 6 &&
    isP(tokens[s + 3], '[') &&
    tokens[s + 4].t === 'str' &&
    tokens[s + 4].v !== null &&
    isP(tokens[s + 5], ']')
  );
}

function lookupParamMember(tokens, [s, e], env) {
  const paramIdent = env?.paramIdent || 'params';
  if (!isId(tokens[s], paramIdent)) return { matched: false, value: null };
  let key = null;
  if (e - s === 3 && isP(tokens[s + 1], '.') && isId(tokens[s + 2])) key = tokens[s + 2].v;
  else if (
    e - s === 4 &&
    isP(tokens[s + 1], '[') &&
    tokens[s + 2].t === 'str' &&
    tokens[s + 2].v !== null &&
    isP(tokens[s + 3], ']')
  ) {
    key = tokens[s + 2].v;
  }
  if (key === null) return { matched: false, value: null };
  return { matched: true, value: env?.params?.has(key) ? env.params.get(key) : ABSENT_VALUE };
}

function evalParamStringExpr(tokens, range, env) {
  const clean = stripParens(tokens, range);
  if (!clean || clean[1] <= clean[0]) return null;
  const [s, e] = clean;

  const fallbackParts = splitTopLevelOp(tokens, clean, FALLBACK_OPS);
  if (fallbackParts) {
    for (const part of fallbackParts) {
      const val = evalParamStringExpr(tokens, part.range, env);
      if (typeof val === 'string') {
        if (part.op === '||' && val === '') continue;
        return val;
      }
      if (val === ABSENT_VALUE) continue;
      return null;
    }
    return null;
  }

  const concatParts = splitTopLevelOp(tokens, clean, CONCAT_OPS);
  if (concatParts) {
    let joined = '';
    for (const part of concatParts) {
      const val = evalParamStringExpr(tokens, part.range, env);
      if (typeof val !== 'string') return null;
      joined += val;
    }
    return joined;
  }

  if (e - s === 1) {
    if (tokens[s].t === 'str') return tokens[s].v;
    if (tokens[s].t === 'id' && env?.consts?.has(tokens[s].v)) return env.consts.get(tokens[s].v);
    return null;
  }

  const paramHit = lookupParamMember(tokens, clean, env);
  if (paramHit.matched) return paramHit.value;
  return isEnvLookup(tokens, clean) ? ABSENT_VALUE : null;
}

function resolveParamString(tokens, range, env) {
  const val = evalParamStringExpr(tokens, range, env);
  return typeof val === 'string' && val ? val : null;
}

// --- param environment for static predictions ---

function detectParamIdent(tokens) {
  for (let i = 0; i + 4 < tokens.length; i += 1) {
    if (!isId(tokens[i], 'export') || !isId(tokens[i + 1], 'default')) continue;
    let p = i + 2;
    if (isId(tokens[p], 'async')) p += 1;
    if (isId(tokens[p], 'function')) {
      p += 1;
      if (isId(tokens[p])) p += 1;
    }
    if (!isP(tokens[p], '(')) continue;
    const close = matchClose(tokens, p);
    if (close === -1) continue;
    const args = splitTopLevel(tokens, p, close);
    if (!args.length || !isP(tokens[args[0][0]], '{')) continue;
    const entries = readObjectEntries(tokens, args[0]);
    const alias = identOf(tokens, entries.get('params'));
    if (alias) return alias;
  }
  return 'params';
}

function findAssignEnd(tokens, start) {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.t === 'p') {
      if (tok.v === '(' || tok.v === '[' || tok.v === '{') depth += 1;
      else if (tok.v === ')' || tok.v === ']' || tok.v === '}') {
        if (depth === 0) return i;
        depth -= 1;
      } else if (depth === 0 && (tok.v === ';' || tok.v === ',')) return i;
    } else if (
      depth === 0 &&
      i > start &&
      isId(tok) &&
      ['const', 'let', 'var', 'return'].includes(tok.v)
    ) {
      return i;
    }
  }
  return tokens.length;
}

function collectParamDestructure(tokens, openBrace, env, assignedCounts) {
  const close = matchClose(tokens, openBrace);
  if (close === -1 || !isP(tokens[close + 1], '=') || !isId(tokens[close + 2], env.paramIdent)) {
    return close;
  }
  for (const [s, e] of splitTopLevel(tokens, openBrace, close)) {
    const keyTok = tokens[s];
    if (!isId(keyTok)) continue;
    let localName = keyTok.v;
    let defaultRange = null;
    if (isP(tokens[s + 1], ':') && isId(tokens[s + 2])) {
      localName = tokens[s + 2].v;
      if (isP(tokens[s + 3], '=')) defaultRange = [s + 4, e];
    } else if (isP(tokens[s + 1], '=')) {
      defaultRange = [s + 2, e];
    }
    const count = (assignedCounts.get(localName) || 0) + 1;
    assignedCounts.set(localName, count);
    if (count > 1) {
      env.consts.set(localName, null);
      continue;
    }
    if (env.params.has(keyTok.v)) {
      env.consts.set(localName, env.params.get(keyTok.v));
    } else if (defaultRange) {
      env.consts.set(localName, evalParamStringExpr(tokens, defaultRange, env));
    } else {
      env.consts.set(localName, ABSENT_VALUE);
    }
  }
  return close + 2;
}

function collectStringBindings(tokens, env) {
  const counts = new Map();
  for (let i = 0; i + 2 < tokens.length; i += 1) {
    if (isId(tokens[i], 'const') || isId(tokens[i], 'let') || isId(tokens[i], 'var')) {
      if (isP(tokens[i + 1], '{')) {
        const end = collectParamDestructure(tokens, i + 1, env, counts);
        if (end > i) i = end;
        continue;
      }
    }
    if (!isId(tokens[i]) || !isP(tokens[i + 1], '=') || isP(tokens[i - 1], '.')) continue;
    if (isId(tokens[i + 2], 'agent') && isP(tokens[i + 3], '(')) continue;
    if (isId(tokens[i + 2], 'await')) continue;
    const name = tokens[i].v;
    const count = (counts.get(name) || 0) + 1;
    counts.set(name, count);
    if (count > 1) {
      env.consts.set(name, null);
      continue;
    }
    const rhsEnd = findAssignEnd(tokens, i + 2);
    const val = evalParamStringExpr(tokens, [i + 2, rhsEnd], env);
    if (typeof val === 'string' || val === ABSENT_VALUE) env.consts.set(name, val);
  }
}

function buildParamEnv(tokens, jobParams) {
  let meta;
  try {
    meta = parseFlowMetaFromTokens(tokens);
  } catch {
    meta = null;
  }
  const params = new Map();
  if (meta?.params) {
    for (const [key, def] of Object.entries(meta.params)) {
      if (def.default !== undefined) params.set(key, def.default);
    }
  }
  if (jobParams && typeof jobParams === 'object' && !Array.isArray(jobParams)) {
    for (const [key, val] of Object.entries(jobParams)) {
      if (val !== undefined && val !== null) params.set(key, String(val));
    }
  }
  const env = { params, paramIdent: detectParamIdent(tokens), consts: new Map() };
  collectStringBindings(tokens, env);
  return env;
}

// --- agent presets ---

function presetFromSpec(spec, opts) {
  const raw = String(spec || '').trim();
  const slash = raw.indexOf('/');
  let target = slash === -1 ? raw : raw.slice(0, slash);
  let model = slash === -1 ? (opts.model ?? null) : raw.slice(slash + 1) || null;
  if (!KNOWN_TARGETS.has(target)) {
    model = null;
    target = null;
  }
  return {
    target,
    model,
    role: opts.role ?? null,
    effort: opts.effort ?? null,
    readonly: Boolean(opts.readonly),
  };
}

function parseAgentCall(tokens, openIdx, env) {
  const close = matchClose(tokens, openIdx);
  if (close === -1) return null;
  const args = splitTopLevel(tokens, openIdx, close);
  if (!args.length) return null;
  const opts = args[1] ? readObjectEntries(tokens, args[1]) : new Map();
  const readonly = literalOf(tokens, opts.get('readonly'));
  return presetFromSpec(resolveParamString(tokens, args[0], env), {
    model: resolveParamString(tokens, opts.get('model'), env),
    role: resolveParamString(tokens, opts.get('role'), env),
    effort: resolveParamString(tokens, opts.get('effort'), env),
    readonly: readonly === true,
  });
}

function collectAgentBindings(tokens, env) {
  const agents = new Map();
  const counts = new Map();
  for (let i = 0; i + 3 < tokens.length; i += 1) {
    if (!isId(tokens[i]) || !isP(tokens[i + 1], '=') || isP(tokens[i - 1], '.')) continue;
    const name = tokens[i].v;
    if (!isId(tokens[i + 2], 'agent') || !isP(tokens[i + 3], '(')) {
      if (agents.has(name)) agents.set(name, null);
      continue;
    }
    const count = (counts.get(name) || 0) + 1;
    counts.set(name, count);
    if (count > 1) {
      agents.set(name, null);
      continue;
    }
    const preset = parseAgentCall(tokens, i + 3, env);
    if (preset) agents.set(name, preset);
  }
  return agents;
}

function resolveAgentExpr(tokens, range, agents, env) {
  if (!range || range[1] <= range[0]) return null;
  const [s, e] = range;
  if (isId(tokens[s], 'agent') && isP(tokens[s + 1], '(') && matchClose(tokens, s + 1) === e - 1) {
    return parseAgentCall(tokens, s + 1, env);
  }
  if (e - s === 1 && isId(tokens[s])) return agents.get(tokens[s].v) || null;
  return null;
}

// --- call sites ---

function stageOption(tokens, entries, kind) {
  if (!entries.has('stage')) return DEFAULT_STAGE[kind];
  const value = literalOf(tokens, entries.get('stage'));
  return typeof value === 'string' && value ? value : null;
}

function receiverOf(tokens, dotIdx, env) {
  const prev = tokens[dotIdx - 1];
  if (isId(prev)) return { name: prev.v };
  if (!isP(prev, ')')) return null;
  for (let i = dotIdx - 2; i >= 1; i -= 1) {
    if (!isP(tokens[i], '(') || matchClose(tokens, i) !== dotIdx - 1) continue;
    return isId(tokens[i - 1], 'agent') ? { preset: parseAgentCall(tokens, i, env) } : null;
  }
  return null;
}

function methodCall(tokens, i, env) {
  const method = tokens[i + 1]?.v;
  if (method !== 'run' && method !== 'continue') return null;
  if (!isP(tokens[i + 2], '(')) return null;
  const receiver = receiverOf(tokens, i, env);
  if (!receiver) return null;
  const close = matchClose(tokens, i + 2);
  if (close === -1) return null;
  const args = splitTopLevel(tokens, i + 2, close);
  const opts = args[1] ? readObjectEntries(tokens, args[1]) : new Map();
  return {
    kind: method,
    pos: i,
    end: close,
    stage: stageOption(tokens, opts, method),
    receiver,
  };
}

function rosterEntries(tokens, range, agents, env) {
  const roster = [];
  for (const [name, valueRange] of readObjectEntries(tokens, range)) {
    let resolved = resolveAgentExpr(tokens, valueRange, agents, env);
    if (!resolved && isP(tokens[valueRange[0]], '{')) {
      resolved = resolveAgentExpr(
        tokens,
        readObjectEntries(tokens, valueRange).get('agent'),
        agents,
        env
      );
    }
    roster.push({ name, agent: resolved });
    if (roster.length >= MAX_ROSTER) break;
  }
  return roster;
}

function listAgents(tokens, range, agents, env) {
  if (!range || !isP(tokens[range[0]], '[')) return [];
  const close = matchClose(tokens, range[0]);
  if (close === -1) return [];
  return splitTopLevel(tokens, range[0], close).map((part) =>
    resolveAgentExpr(tokens, part, agents, env)
  );
}

function primitiveCall(tokens, i, agents, env) {
  const kind = tokens[i].v;
  const close = matchClose(tokens, i + 1);
  if (close === -1) return null;
  const args = splitTopLevel(tokens, i + 1, close);
  const opts = args[1] ? readObjectEntries(tokens, args[1]) : new Map();
  const call = { kind, pos: i, end: close, stage: stageOption(tokens, opts, kind) };
  if (kind === 'refine') {
    const max = literalOf(tokens, opts.get('maxRounds'));
    call.max = Number.isInteger(max) ? max : opts.has('maxRounds') ? null : 2;
    call.evaluator = resolveAgentExpr(tokens, opts.get('evaluator'), agents, env);
    call.session = args[0] ? identOf(tokens, args[0]) : null;
  } else if (kind === 'orchestrate') {
    call.lead = resolveAgentExpr(tokens, opts.get('lead'), agents, env);
    call.roster = opts.has('workers')
      ? rosterEntries(tokens, opts.get('workers'), agents, env)
      : [];
  } else {
    call.analysts = listAgents(tokens, opts.get('agents'), agents, env);
    call.synthesizer = resolveAgentExpr(tokens, opts.get('synthesizer'), agents, env);
  }
  return call;
}

function parallelRegions(tokens) {
  const regions = [];
  for (let i = 0; i + 4 < tokens.length; i += 1) {
    if (!isId(tokens[i], 'Promise') || !isP(tokens[i + 1], '.')) continue;
    const method = tokens[i + 2]?.v;
    if (method !== 'all' && method !== 'allSettled') continue;
    if (!isP(tokens[i + 3], '(')) continue;
    const close = matchClose(tokens, i + 3);
    if (close !== -1) regions.push({ pos: i, start: i + 3, end: close });
  }
  return regions;
}

function collectCalls(tokens, agents, env) {
  const calls = [];
  for (let i = 0; i + 2 < tokens.length; i += 1) {
    const tok = tokens[i];
    let call = null;
    if (isP(tok, '.') && isId(tokens[i + 1])) call = methodCall(tokens, i, env);
    else if (isId(tok) && DEFAULT_STAGE[tok.v] && tok.v !== 'run' && tok.v !== 'continue') {
      if (isP(tokens[i + 1], '(') && !isP(tokens[i - 1], '.')) {
        call = primitiveCall(tokens, i, agents, env);
      }
    }
    if (call && call.stage) calls.push(call);
  }
  return calls;
}

// --- session tracking: which agent (and origin stage) a session variable belongs to ---

function assignedNames(tokens, callPos) {
  let i = callPos - 1;
  if (isId(tokens[i], 'await')) i -= 1;
  if (!isP(tokens[i], '=')) return null;
  const lhs = tokens[i - 1];
  if (isId(lhs)) return [lhs.v];
  if (!isP(lhs, ']')) return null;
  const names = [];
  for (let j = i - 2; j >= 0 && !isP(tokens[j], '['); j -= 1) {
    if (isId(tokens[j])) names.unshift(tokens[j].v);
    else if (!isP(tokens[j], ',')) return null;
  }
  return names;
}

function sessionInfo(call, agents, sessions) {
  if (call.kind === 'run') {
    const preset = call.receiver.preset || agents.get(call.receiver.name) || null;
    return { agent: preset, origin: call.stage };
  }
  if (call.kind === 'orchestrate') return { agent: call.lead, origin: call.stage };
  if (call.kind === 'continue') return sessions.get(call.receiver.name) || null;
  if (call.kind === 'refine') return sessions.get(call.session) || null;
  return null;
}

function bindRegion(tokens, region, calls, sessions) {
  const names = assignedNames(tokens, region.pos);
  const listOpen = region.start + 1;
  if (!names || names.length < 2 || !isP(tokens[listOpen], '[')) return;
  const parts = splitTopLevel(tokens, listOpen, matchClose(tokens, listOpen));
  parts.forEach(([s, e], idx) => {
    const inner = calls.find((c) => c.pos >= s && c.pos < e && c.info);
    if (inner && names[idx]) sessions.set(names[idx], inner.info);
  });
}

// Walks calls in source order; `[a, b] = await Promise.all([...])` binds once the region closes.
function trackSessions(tokens, calls, regions, agents) {
  const sessions = new Map();
  const pending = [...regions].sort((a, b) => a.end - b.end);
  for (const call of calls) {
    while (pending.length && pending[0].end < call.pos) {
      bindRegion(tokens, pending.shift(), calls, sessions);
    }
    call.info = sessionInfo(call, agents, sessions);
    const names = assignedNames(tokens, call.pos);
    if (names?.length === 1 && call.info) sessions.set(names[0], call.info);
  }
}

// For `x.run(...)` the call token is the `.`; step back over the receiver for assignment checks.
function callStartPos(tokens, call) {
  if (call.kind !== 'run' && call.kind !== 'continue') return call.pos;
  if (isId(tokens[call.pos - 1])) return call.pos - 1;
  for (let i = call.pos - 2; i >= 1; i -= 1) {
    if (isP(tokens[i], '(') && matchClose(tokens, i) === call.pos - 1) return i - 1;
  }
  return call.pos;
}

function toPlanStage(call) {
  const base = { name: call.stage, kind: call.kind };
  if (call.kind === 'run') return { ...base, agent: call.info?.agent || null };
  if (call.kind === 'continue') {
    return { ...base, agent: call.info?.agent || null, from: call.info?.origin || null };
  }
  if (call.kind === 'refine') {
    return {
      ...base,
      max: call.max,
      evaluator: call.evaluator,
      fixer: call.info?.agent || null,
      from: call.info?.origin || null,
    };
  }
  if (call.kind === 'orchestrate') return { ...base, lead: call.lead, roster: call.roster };
  return { ...base, analysts: call.analysts, synthesizer: call.synthesizer };
}

export function scanFlowPlan(source, params = null) {
  const tokens = tokenizeFlowSource(String(source || ''));
  const env = buildParamEnv(tokens, params);
  const agents = collectAgentBindings(tokens, env);
  const calls = collectCalls(tokens, agents, env);
  for (const call of calls) call.pos = callStartPos(tokens, call);
  calls.sort((a, b) => a.pos - b.pos);
  const regions = parallelRegions(tokens);
  trackSessions(tokens, calls, regions, agents);

  const tiers = [];
  const seen = new Set();
  const regionTier = new Map();
  for (const call of calls) {
    if (seen.has(call.stage) || seen.size >= MAX_PLAN_STAGES) continue;
    seen.add(call.stage);
    const region = regions.find((r) => call.pos > r.start && call.pos < r.end);
    const stage = toPlanStage(call);
    if (region && regionTier.has(region)) regionTier.get(region).push(stage);
    else {
      const tier = [stage];
      tiers.push(tier);
      if (region) regionTier.set(region, tier);
    }
  }
  return tiers.length ? tiers : null;
}

function canonicalParamsKey(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return '';
  const entries = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? JSON.stringify(entries) : '';
}

function readFlowPlan(flowFile, params) {
  if (!flowFile) return null;
  try {
    const stat = fs.statSync(flowFile);
    if (!stat.isFile() || stat.size > MAX_FLOW_SOURCE_BYTES) return null;
    const cacheKey = `${flowFile}\0${canonicalParamsKey(params)}`;
    const cached = planCache.get(cacheKey);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.plan;
    const plan = scanFlowPlan(fs.readFileSync(flowFile, 'utf8'), params);
    // Clear at 64 entries instead of LRU; revisit if a sidecar opens >64 distinct flow+param pairs.
    if (planCache.size >= PLAN_CACHE_LIMIT) planCache.clear();
    planCache.set(cacheKey, { mtimeMs: stat.mtimeMs, size: stat.size, plan });
    return plan;
  } catch {
    return null;
  }
}

function clip(text, max) {
  const s = String(text || '').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function readTraceSteps(traceFile) {
  try {
    const parsed = JSON.parse(readTextRetry(traceFile));
    const steps = Array.isArray(parsed?.steps) ? parsed.steps : [];
    const superseded = supersededStepIndices(steps);
    const offset = Math.max(0, steps.length - MAX_TRACE_STEPS);
    return steps.slice(offset).map((s, index) => ({
      stage: s.stage ? String(s.stage) : null,
      role: s.role || null,
      job_id: s.jobId || null,
      target: s.target || null,
      resume_stage: s.resumeStage || null,
      started_at: s.startedAt || null,
      status: s.status || null,
      verdict: s.verdict || null,
      ...(superseded.has(offset + index) ? { historical: true } : {}),
      summary: clip(s.summary, SUMMARY_MAX_CHARS),
    }));
  } catch {
    return [];
  }
}

// Never throws: a missing flow file or trace just yields `plan: null` / `steps: []`.
export function readFlowGraph({ job, spec }) {
  const jobsDir = job?.spec_file ? path.dirname(job.spec_file) : null;
  return {
    name: spec?.flow_name || job?.model || null,
    plan: readFlowPlan(spec?.flow_file || null, spec?.params || null),
    steps: jobsDir ? readTraceSteps(path.join(jobsDir, `${job.id}.trace.json`)) : [],
  };
}
