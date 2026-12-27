// Passive static lexer and expression helpers shared by flow metadata discovery and board graphs.
// Never imports or executes flow code.
import fs from 'node:fs';
import { normalizeFlowMeta } from './params.mjs';

export const MAX_FLOW_SOURCE_BYTES = 256 * 1024;

const PUNCT_RE = /[()[\]{},.:;=]/u;
const SINGLE_OP_RE = /[+\-?!|&<>*/%]/u;
const IDENT_RE = /[A-Za-z0-9_$]/u;
const THREE_CHAR_OPS = new Set(['===', '!==']);
const TWO_CHAR_OPS = new Set(['||', '??', '&&', '==', '!=', '=>', '<=', '>=']);
const CLOSER = { '(': ')', '[': ']', '{': '}' };
const CONCAT_OPS = new Set(['+']);
const DECL_KEYWORDS = new Set(['const', 'let', 'var']);
const STATEMENT_STOPS = new Set([
  'export',
  'import',
  'const',
  'let',
  'var',
  'function',
  'async',
  'class',
]);
const SIMPLE_ESCAPES = {
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  v: '\v',
  0: '\0',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '`': '`',
};

function skipComment(src, i) {
  if (src[i] !== '/') return i;
  if (src[i + 1] === '/') {
    const end = src.indexOf('\n', i);
    return end === -1 ? src.length : end;
  }
  if (src[i + 1] === '*') {
    const end = src.indexOf('*/', i + 2);
    return end === -1 ? src.length : end + 2;
  }
  return i;
}

function skipQuoted(src, i, quote) {
  let j = i + 1;
  while (j < src.length && src[j] !== quote) j += src[j] === '\\' ? 2 : 1;
  return j < src.length ? j + 1 : src.length;
}

function skipTemplateExpr(src, start) {
  let j = start;
  let depth = 1;
  while (j < src.length && depth > 0) {
    const afterComment = skipComment(src, j);
    if (afterComment !== j) {
      j = afterComment;
      continue;
    }
    const ch = src[j];
    if (ch === "'" || ch === '"' || ch === '`') {
      j = skipQuoted(src, j, ch);
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    j += 1;
  }
  return j;
}

function decodeHexEscape(src, j, next) {
  if (next === 'x') {
    const hex = src.slice(j + 2, j + 4);
    if (/^[0-9a-fA-F]{2}$/u.test(hex)) {
      return { text: String.fromCharCode(parseInt(hex, 16)), next: j + 4 };
    }
    return null;
  }
  if (next !== 'u') return null;
  if (src[j + 2] === '{') {
    const end = src.indexOf('}', j + 3);
    const hex = end !== -1 ? src.slice(j + 3, end) : '';
    const cp = /^[0-9a-fA-F]{1,6}$/u.test(hex) ? parseInt(hex, 16) : NaN;
    if (Number.isInteger(cp) && cp <= 0x10ffff) {
      return { text: String.fromCodePoint(cp), next: end + 1 };
    }
    return null;
  }
  const hex = src.slice(j + 2, j + 6);
  if (/^[0-9a-fA-F]{4}$/u.test(hex)) {
    return { text: String.fromCharCode(parseInt(hex, 16)), next: j + 6 };
  }
  return null;
}

function decodeEscape(src, j) {
  const next = src[j + 1];
  if (next === undefined) return { text: '', next: j + 1 };
  if (next === '\n') return { text: '', next: j + 2 };
  if (next === '\r') return { text: '', next: src[j + 2] === '\n' ? j + 3 : j + 2 };
  const hex = decodeHexEscape(src, j, next);
  if (hex) return hex;
  return {
    text: Object.hasOwn(SIMPLE_ESCAPES, next) ? SIMPLE_ESCAPES[next] : next,
    next: j + 2,
  };
}

function readString(src, i) {
  const quote = src[i];
  let j = i + 1;
  let value = '';
  let interpolated = false;
  while (j < src.length && src[j] !== quote) {
    if (src[j] === '\\') {
      const esc = decodeEscape(src, j);
      value += esc.text;
      j = esc.next;
      continue;
    }
    if (quote === '`' && src[j] === '$' && src[j + 1] === '{') {
      interpolated = true;
      j = skipTemplateExpr(src, j + 2);
      continue;
    }
    value += src[j];
    j += 1;
  }
  const terminated = j < src.length && src[j] === quote;
  return {
    token: { t: 'str', v: terminated && !interpolated ? value : null },
    end: terminated ? j + 1 : src.length,
  };
}

function readWord(src, i) {
  let j = i;
  while (j < src.length && IDENT_RE.test(src[j])) j += 1;
  const word = src.slice(i, j);
  return { token: { t: /^\d/u.test(word) ? 'num' : 'id', v: word }, end: j };
}

export function tokenizeFlowSource(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const afterComment = skipComment(src, i);
    if (afterComment !== i) {
      i = afterComment;
      continue;
    }
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const { token, end } = readString(src, i);
      tokens.push(token);
      i = end;
      continue;
    }
    if (IDENT_RE.test(ch)) {
      const { token, end } = readWord(src, i);
      tokens.push(token);
      i = end;
      continue;
    }
    const three = src.slice(i, i + 3);
    if (THREE_CHAR_OPS.has(three)) {
      tokens.push({ t: 'op', v: three });
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      tokens.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if (PUNCT_RE.test(ch)) tokens.push({ t: 'p', v: ch });
    else if (SINGLE_OP_RE.test(ch)) tokens.push({ t: 'op', v: ch });
    i += 1;
  }
  return tokens;
}

// --- token helpers ---

export const isP = (tok, v) => Boolean(tok) && tok.t === 'p' && tok.v === v;
export const isId = (tok, v) => Boolean(tok) && tok.t === 'id' && (v === undefined || tok.v === v);
export const isOp = (tok, v) => Boolean(tok) && tok.t === 'op' && (v === undefined || tok.v === v);

export function matchClose(tokens, openIdx) {
  const open = tokens[openIdx]?.v;
  const close = CLOSER[open];
  if (!close) return -1;
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i += 1) {
    if (tokens[i].t !== 'p') continue;
    if (tokens[i].v === open) depth += 1;
    else if (tokens[i].v === close) depth -= 1;
    if (depth === 0) return i;
  }
  return -1;
}

const OPENS = new Set(['(', '[', '{']);
const CLOSES = new Set([')', ']', '}']);

function depthDelta(tok) {
  if (tok.t !== 'p') return 0;
  if (OPENS.has(tok.v)) return 1;
  return CLOSES.has(tok.v) ? -1 : 0;
}

// Splits (open, close) exclusive into top-level comma-separated [start, end) ranges.
export function splitTopLevel(tokens, open, close) {
  const parts = [];
  let start = open + 1;
  let depth = 0;
  for (let i = open + 1; i < close; i += 1) {
    const tok = tokens[i];
    const delta = depthDelta(tok);
    if (delta !== 0) depth += delta;
    else if (depth === 0 && isP(tok, ',')) {
      parts.push([start, i]);
      start = i + 1;
    }
  }
  if (start < close) parts.push([start, close]);
  return parts;
}

export function readObjectEntries(tokens, [start, end]) {
  const entries = new Map();
  if (!isP(tokens[start], '{')) return entries;
  const close = matchClose(tokens, start);
  if (close === -1 || close >= end) return entries;
  for (const [s, e] of splitTopLevel(tokens, start, close)) {
    const keyTok = tokens[s];
    if (!keyTok || (keyTok.t !== 'id' && keyTok.t !== 'str') || keyTok.v === null) continue;
    if (isP(tokens[s + 1], ':')) entries.set(keyTok.v, [s + 2, e]);
    else if (s + 1 === e && keyTok.t === 'id') entries.set(keyTok.v, [s, e]);
  }
  return entries;
}

export function stripParens(tokens, range) {
  if (!range) return null;
  let [s, e] = range;
  while (s + 1 < e && isP(tokens[s], '(') && matchClose(tokens, s) === e - 1) {
    s += 1;
    e -= 1;
  }
  return [s, e];
}

function unwrapObjectFreeze(tokens, range) {
  const clean = stripParens(tokens, range);
  if (!clean) return null;
  const [s, e] = clean;
  if (
    e - s >= 5 &&
    isId(tokens[s], 'Object') &&
    isP(tokens[s + 1], '.') &&
    isId(tokens[s + 2], 'freeze') &&
    isP(tokens[s + 3], '(') &&
    matchClose(tokens, s + 3) === e - 1
  ) {
    const args = splitTopLevel(tokens, s + 3, e - 1);
    if (args.length === 1) return stripParens(tokens, args[0]);
  }
  return clean;
}

function parseNumericLiteral(tokens, s, e) {
  const neg = isOp(tokens[s], '-');
  const start = neg ? s + 1 : s;
  const len = e - start;
  let raw = null;
  if (len === 1 && tokens[start].t === 'num') raw = tokens[start].v;
  else if (
    len === 3 &&
    tokens[start].t === 'num' &&
    isP(tokens[start + 1], '.') &&
    tokens[start + 2].t === 'num'
  ) {
    raw = `${tokens[start].v}.${tokens[start + 2].v}`;
  }
  return raw === null ? undefined : neg ? -Number(raw) : Number(raw);
}

export function literalOf(tokens, range) {
  const clean = stripParens(tokens, range);
  if (!clean || clean[1] <= clean[0]) return undefined;
  const [s, e] = clean;
  if (e - s === 1) {
    const tok = tokens[s];
    if (tok.t === 'str') return tok.v === null ? undefined : tok.v;
    if (isId(tok, 'true')) return true;
    if (isId(tok, 'false')) return false;
    if (isId(tok, 'null')) return null;
  }
  return parseNumericLiteral(tokens, s, e);
}

export function identOf(tokens, range) {
  if (!range || range[1] <= range[0]) return null;
  const tok = tokens[range[0]];
  return isId(tok) ? tok.v : null;
}

// --- expression splitting and static scalar evaluation ---

export function splitTopLevelOp(tokens, [s, e], opSet) {
  const parts = [];
  let start = s;
  let depth = 0;
  for (let i = s; i < e; i += 1) {
    const tok = tokens[i];
    const delta = depthDelta(tok);
    if (delta !== 0) {
      depth += delta;
      continue;
    }
    if (depth === 0 && tok.t === 'op' && opSet.has(tok.v)) {
      parts.push({ range: [start, i], op: tok.v });
      start = i + 1;
    }
  }
  if (!parts.length) return null;
  parts.push({ range: [start, e], op: null });
  return parts;
}

function evalStaticConcat(tokens, range, consts) {
  const parts = splitTopLevelOp(tokens, range, CONCAT_OPS);
  if (!parts) return undefined;
  let out = '';
  for (const part of parts) {
    const res = evalStaticScalar(tokens, part.range, consts);
    if (!res.ok || typeof res.value !== 'string') return undefined;
    out += res.value;
  }
  return out;
}

function evalStaticScalar(tokens, range, consts) {
  const clean = stripParens(tokens, range);
  if (!clean || clean[1] <= clean[0]) return { ok: false };
  const [s, e] = clean;
  if (e - s === 1 && isId(tokens[s], 'undefined')) return { ok: true, value: undefined };
  if (e - s === 1 && isId(tokens[s]) && consts?.has(tokens[s].v)) {
    const bound = consts.get(tokens[s].v);
    return bound?.ok ? bound : { ok: false };
  }
  const lit = literalOf(tokens, clean);
  if (lit !== undefined) return { ok: true, value: lit };
  const concat = evalStaticConcat(tokens, clean, consts);
  return concat !== undefined ? { ok: true, value: concat } : { ok: false };
}

// --- static `export const meta = { ... }` extraction ---

function findStatementEnd(tokens, start) {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const delta = depthDelta(tok);
    if (delta !== 0) depth = Math.max(0, depth + delta);
    else if (depth === 0 && isP(tok, ';')) return i;
    else if (depth === 0 && i > start && tok.t === 'id' && STATEMENT_STOPS.has(tok.v)) return i;
  }
  return tokens.length;
}

function findRhsRange(tokens, eqIdx) {
  const start = eqIdx + 1;
  if (start >= tokens.length) return [start, start];
  if (isP(tokens[start], '{') || isP(tokens[start], '[') || isP(tokens[start], '(')) {
    const close = matchClose(tokens, start);
    if (close !== -1 && (close + 1 >= tokens.length || isP(tokens[close + 1], ';'))) {
      return [start, close + 1];
    }
  }
  return [start, findStatementEnd(tokens, start)];
}

function parseExportListMetaName(tokens, braceIdx) {
  const close = matchClose(tokens, braceIdx);
  if (close === -1) return { name: null, next: braceIdx + 1 };
  let metaLocal = null;
  for (const [s, e] of splitTopLevel(tokens, braceIdx, close)) {
    if (e - s === 1 && isId(tokens[s], 'meta')) metaLocal = 'meta';
    else if (
      e - s === 3 &&
      isId(tokens[s]) &&
      isId(tokens[s + 1], 'as') &&
      isId(tokens[s + 2], 'meta')
    ) {
      metaLocal = tokens[s].v;
    }
  }
  if (metaLocal && isId(tokens[close + 1], 'from')) {
    return { name: '__reexport__', next: close + 1 };
  }
  return { name: metaLocal, next: close + 1 };
}

function matchTopLevelVarDecl(tokens, i) {
  const isExport = isId(tokens[i], 'export');
  const kwIdx = isExport ? i + 1 : i;
  const kw = tokens[kwIdx];
  if (!kw || kw.t !== 'id' || !DECL_KEYWORDS.has(kw.v)) return null;
  const nameTok = tokens[kwIdx + 1];
  if (!isId(nameTok) || !isP(tokens[kwIdx + 2], '=')) return null;
  return {
    isExport,
    isConst: kw.v === 'const',
    name: nameTok.v,
    range: findRhsRange(tokens, kwIdx + 2),
  };
}

function scanTopLevelMetaDecl(tokens) {
  const decls = new Map();
  const consts = new Map();
  let directRange = null;
  let exportedLocal = null;
  let depth = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const delta = depthDelta(tokens[i]);
    if (delta !== 0) {
      depth = Math.max(0, depth + delta);
      continue;
    }
    if (depth !== 0) continue;
    if (isId(tokens[i], 'export') && isP(tokens[i + 1], '{')) {
      const parsed = parseExportListMetaName(tokens, i + 1);
      if (parsed.name) exportedLocal = parsed.name;
      i = parsed.next - 1;
      continue;
    }
    const decl = matchTopLevelVarDecl(tokens, i);
    if (!decl) continue;
    decls.set(decl.name, decl.range);
    if (decl.isConst) {
      const evaluated = evalStaticScalar(tokens, decl.range, consts);
      if (evaluated.ok) consts.set(decl.name, evaluated);
    }
    if (decl.isExport && decl.name === 'meta') directRange = decl.range;
    i = Math.max(i, decl.range[1] - 1);
  }
  return {
    metaRange: directRange || (exportedLocal ? decls.get(exportedLocal) || null : null),
    hasExportedMeta: Boolean(directRange || exportedLocal),
    consts,
  };
}

function nonStaticMetaError(flowFile, field) {
  const target = field ? `\`meta.${field}\`` : '`meta`';
  return new Error(
    `Flow module "${flowFile}" exports non-static ${target}; ` +
      'use static literals so discovery can inspect it without executing code.'
  );
}

function readStaticObjectEntries(tokens, [start, end], flowFile, field) {
  const entries = new Map();
  const close = matchClose(tokens, start);
  if (close === -1 || close >= end) throw nonStaticMetaError(flowFile, field);
  for (const [s, e] of splitTopLevel(tokens, start, close)) {
    const keyTok = tokens[s];
    if (!keyTok || (keyTok.t !== 'id' && keyTok.t !== 'str') || keyTok.v === null) {
      throw nonStaticMetaError(flowFile, field);
    }
    if (isP(tokens[s + 1], ':')) entries.set(keyTok.v, [s + 2, e]);
    else if (s + 1 === e && keyTok.t === 'id') entries.set(keyTok.v, [s, e]);
    else throw nonStaticMetaError(flowFile, field);
  }
  return entries;
}

function isObjectRange(tokens, range) {
  return Boolean(
    range &&
    range[1] > range[0] &&
    isP(tokens[range[0]], '{') &&
    matchClose(tokens, range[0]) === range[1] - 1
  );
}

function evalStaticParamEntry(tokens, range, consts, key, flowFile) {
  const clean = unwrapObjectFreeze(tokens, range);
  if (!clean || clean[1] <= clean[0]) throw nonStaticMetaError(flowFile, `params.${key}`);
  if (isObjectRange(tokens, clean)) {
    const obj = {};
    for (const [subKey, subRange] of readStaticObjectEntries(
      tokens,
      clean,
      flowFile,
      `params.${key}`
    )) {
      const evaluated = evalStaticScalar(tokens, subRange, consts);
      if (!evaluated.ok) throw nonStaticMetaError(flowFile, `params.${key}.${subKey}`);
      obj[subKey] = evaluated.value;
    }
    return obj;
  }
  const scalar = evalStaticScalar(tokens, clean, consts);
  if (!scalar.ok) throw nonStaticMetaError(flowFile, `params.${key}`);
  return scalar.value;
}

function evalStaticMetaParams(tokens, range, consts, flowFile) {
  const clean = unwrapObjectFreeze(tokens, range);
  if (!clean || clean[1] <= clean[0]) throw nonStaticMetaError(flowFile, 'params');
  if (isObjectRange(tokens, clean)) {
    const params = {};
    for (const [key, valRange] of readStaticObjectEntries(tokens, clean, flowFile, 'params')) {
      params[key] = evalStaticParamEntry(tokens, valRange, consts, key, flowFile);
    }
    return params;
  }
  const scalar = evalStaticScalar(tokens, clean, consts);
  if (scalar.ok) return scalar.value;
  if (isP(tokens[clean[0]], '[')) return [];
  throw nonStaticMetaError(flowFile, 'params');
}

export function parseFlowMetaFromTokens(tokens, flowFile = 'flow') {
  const { metaRange, hasExportedMeta, consts } = scanTopLevelMetaDecl(tokens);
  if (!hasExportedMeta) return null;
  if (!metaRange) throw nonStaticMetaError(flowFile);
  const clean = unwrapObjectFreeze(tokens, metaRange);
  if (!clean || clean[1] <= clean[0]) throw nonStaticMetaError(flowFile);
  if (!isObjectRange(tokens, clean)) {
    const scalar = evalStaticScalar(tokens, clean, consts);
    if (scalar.ok) return normalizeFlowMeta(scalar.value, flowFile);
    if (isP(tokens[clean[0]], '[')) return normalizeFlowMeta([], flowFile);
    throw nonStaticMetaError(flowFile);
  }
  const rawMeta = {};
  for (const [key, valRange] of readStaticObjectEntries(tokens, clean, flowFile)) {
    if (key === 'params') {
      rawMeta.params = evalStaticMetaParams(tokens, valRange, consts, flowFile);
      continue;
    }
    const evaluated = evalStaticScalar(tokens, valRange, consts);
    if (!evaluated.ok) {
      if (key === 'description' || key === 'guidance') throw nonStaticMetaError(flowFile, key);
      continue;
    }
    rawMeta[key] = evaluated.value;
  }
  return normalizeFlowMeta(rawMeta, flowFile);
}

export function parseFlowMetaStatic(source, flowFile = 'flow') {
  return parseFlowMetaFromTokens(tokenizeFlowSource(String(source || '')), flowFile);
}

export function readFlowMetaStatic(flowFile) {
  const stat = fs.statSync(flowFile);
  if (!stat.isFile() || stat.size > MAX_FLOW_SOURCE_BYTES) {
    throw new Error(`Flow file "${flowFile}" exceeds static metadata inspection limit.`);
  }
  return parseFlowMetaStatic(fs.readFileSync(flowFile, 'utf8'), flowFile);
}

export function readFlowMetaSafe(flowFile) {
  try {
    return readFlowMetaStatic(flowFile);
  } catch {
    return null;
  }
}
