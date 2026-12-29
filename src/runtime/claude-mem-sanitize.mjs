import { createHash } from 'node:crypto';

export const CLAUDE_MEM_DEFAULT_URL = 'http://127.0.0.1:37777';
export const CLAUDE_MEM_USER_AGENT = 'claude-mem-cospan/0.1.0';
export const CLAUDE_MEM_MAX_RESPONSE_BYTES = 1024 * 1024;
export const CLAUDE_MEM_DEFAULT_TIMEOUT_MS = 10_000;
export const CLAUDE_MEM_MAX_JSON_DEPTH = 64;
export const CLAUDE_MEM_MAX_INT_DIGITS = 4300;
export const CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS = 200_000;
export const CLAUDE_MEM_DEFAULT_MAX_SCAN_STEPS = CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS * 4 + 64;
const CLAUDE_MEM_MAX_SCRUB_PASSES = 8;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

const SECRET_PATTERNS = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
    '[REDACTED_PEM]',
  ],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/gi, '[REDACTED_PEM]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, '[REDACTED]'],
  [
    /(?<![A-Za-z0-9])sk-(?:proj-|ant-[a-z0-9]+-|live-|test-)?[A-Za-z0-9_-]{8,}(?![A-Za-z0-9])/gi,
    '[REDACTED]',
  ],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{12,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
  [/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_]{8,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
  [/(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{12,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
  [/(?<![A-Za-z0-9])AKIA[A-Z0-9]{12,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
  [/(?<![A-Za-z0-9])xox[bpas]-[A-Za-z0-9-]{8,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
];

export function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isAsciiWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

export function deriveClaudeMemProject(workspaceDir) {
  if (typeof workspaceDir !== 'string' || CONTROL_CHARS_RE.test(workspaceDir)) {
    throw new Error('Claude-Mem workspaceDir must be a valid path without control characters');
  }
  const trimmed = workspaceDir.trim();
  if (!trimmed) {
    throw new Error('Claude-Mem workspaceDir must not be empty');
  }
  const unixNormalized = trimmed.replaceAll('\\', '/').replace(/\/+$/, '') || '/';
  const parts = unixNormalized.split('/').filter(Boolean);
  const rawBase = parts.at(-1) || 'workspace';
  const base = rawBase.replace(/[^A-Za-z0-9._-]/g, '-') || 'workspace';
  const hash8 = createHash('sha256').update(unixNormalized).digest('hex').slice(0, 8);
  return `${base}-${hash8}`;
}

export function validateClaudeMemProject(project, lockedProject) {
  if (typeof project !== 'string' || CONTROL_CHARS_RE.test(project)) {
    throw new Error('Claude-Mem project must be a non-empty string without control chars');
  }
  const trimmed = project.trim();
  if (!trimmed) {
    throw new Error('Claude-Mem project must not be empty');
  }
  if (lockedProject !== undefined && trimmed !== lockedProject) {
    throw new Error('Claude-Mem project does not match the configured project lock');
  }
  return trimmed;
}

function isIpv4Loopback(host) {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
  }
  return Number(parts[0]) === 127;
}

function isMappedIpv4Loopback(tail) {
  if (isIpv4Loopback(tail)) return true;
  const hexParts = tail.split(':');
  if (hexParts.length !== 2) return false;
  if (!hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) return false;
  return Number.parseInt(hexParts[0], 16) >> 8 === 127;
}

function isIpv6Loopback(rawHost) {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const lower = host.toLowerCase();
  if (lower === '::1' || lower === '0:0:0:0:0:0:0:1') return true;
  if (lower.startsWith('::ffff:')) return isMappedIpv4Loopback(lower.slice(7));
  if (lower.startsWith('0:0:0:0:0:ffff:')) return isMappedIpv4Loopback(lower.slice(15));
  return false;
}

export function isLoopbackHostname(hostname) {
  const lower = String(hostname || '')
    .trim()
    .toLowerCase();
  if (!lower) return false;
  if (lower === 'localhost') return true;
  return isIpv4Loopback(lower) || isIpv6Loopback(lower);
}

export function validateClaudeMemWorkerUrl(rawUrl = CLAUDE_MEM_DEFAULT_URL, options = {}) {
  if (typeof rawUrl !== 'string' || CONTROL_CHARS_RE.test(rawUrl)) {
    throw new Error('Claude-Mem worker URL contains invalid control characters');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Claude-Mem worker URL must not be empty');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Claude-Mem worker URL is invalid');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Claude-Mem worker URL must use http:// or https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Claude-Mem worker URL must not embed credentials');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Claude-Mem worker URL must not include query or fragment');
  }
  if (!parsed.hostname) {
    throw new Error('Claude-Mem worker URL is missing a hostname');
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (!loopback && !options.allowRemote) {
    throw new Error('Claude-Mem worker URL must be loopback unless allowRemote is true');
  }
  if (!loopback && parsed.protocol !== 'https:') {
    throw new Error('Remote Claude-Mem worker URLs require https://');
  }
  return parsed;
}

export function validateOptionalToken(token) {
  if (token === undefined || token === null) return undefined;
  if (typeof token !== 'string' || CONTROL_CHARS_RE.test(token)) {
    throw new Error('Claude-Mem token contains invalid control characters');
  }
  const trimmed = token.trim();
  return trimmed || undefined;
}

function matchesIgnoreCaseAt(input, index, lowerAscii) {
  if (index + lowerAscii.length > input.length) return false;
  for (let i = 0; i < lowerAscii.length; i += 1) {
    const code = input.charCodeAt(index + i);
    const lowerCode = code >= 65 && code <= 90 ? code + 32 : code;
    if (lowerCode !== lowerAscii.charCodeAt(i)) return false;
  }
  return true;
}

function scanTagEnd(input, startPos, stepsRef, maxSteps, allowSelfClosing) {
  let pos = startPos;
  let quote = null;
  let prevNonSpace = '';
  while (pos < input.length) {
    if (++stepsRef.count > maxSteps) return { exceeded: true };
    const ch = input[pos];
    if (quote !== null) {
      if (ch === quote) quote = null;
      pos += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      prevNonSpace = ch;
      pos += 1;
      continue;
    }
    if (ch === '>') {
      return {
        closed: true,
        pos: pos + 1,
        selfClosing: allowSelfClosing && prevNonSpace === '/',
      };
    }
    if (ch === '<') return { closed: false, hitLt: true, pos };
    if (!isAsciiWhitespace(ch)) prevNonSpace = ch;
    pos += 1;
  }
  return { closed: false, hitLt: false, pos };
}

function isReconstructedSpan(origIndex, start, endExclusive) {
  if (endExclusive <= start) return false;
  return origIndex[endExclusive - 1] - origIndex[start] !== endExclusive - 1 - start;
}

function appendRange(charsOut, idxOut, input, origIndex, start, end) {
  if (start < 0 || end <= start) return;
  for (let i = start; i < end; i += 1) {
    charsOut.push(input[i]);
    idxOut.push(origIndex[i]);
  }
}

function tryCloseFrame(state, lt, tag, origIndex) {
  const stack = state.stack;
  if (stack.length === 0) {
    appendRange(state.charsOut, state.idxOut, state.input, origIndex, state.keepStart, lt);
    state.keepStart = tag.pos;
    state.removed = true;
    state.removedClosed = true;
    return;
  }
  const closerReconstructed = isReconstructedSpan(origIndex, lt, tag.pos);
  const topReconstructed = stack[stack.length - 1];
  // Reconstructed </private> closers must never pop an original outer <private> scope.
  if (!topReconstructed && closerReconstructed) return;
  stack.pop();
  if (stack.length === 0) {
    state.keepStart = tag.pos;
    state.removed = true;
    state.removedClosed = true;
  }
}

function handleOpenPrivate(state, lt, tag, origIndex) {
  if (tag.closed) {
    if (state.stack.length === 0) {
      appendRange(state.charsOut, state.idxOut, state.input, origIndex, state.keepStart, lt);
    }
    if (!tag.selfClosing) {
      state.stack.push(isReconstructedSpan(origIndex, lt, tag.pos));
      state.keepStart = -1;
    } else if (state.stack.length === 0) {
      state.keepStart = tag.pos;
      state.removedClosed = true;
    }
    state.removed = true;
    state.cursor = tag.pos;
    return;
  }
  if (!tag.hitLt) {
    if (state.stack.length === 0) {
      appendRange(state.charsOut, state.idxOut, state.input, origIndex, state.keepStart, lt);
    }
    state.keepStart = -1;
    state.removed = true;
    state.cursor = state.input.length;
    return;
  }
  state.cursor = tag.pos;
}

function tryProcessTagAt(state, origIndex, lt, stepsRef, maxSteps) {
  const { input } = state;
  const len = input.length;
  const nextCode = lt + 1 < len ? input.charCodeAt(lt + 1) : 0;
  if (nextCode === 47 && matchesIgnoreCaseAt(input, lt + 2, 'private')) {
    const nextCh = lt + 9 < len ? input[lt + 9] : '';
    if (nextCh === '>' || isAsciiWhitespace(nextCh)) {
      const tag = scanTagEnd(input, lt + 9, stepsRef, maxSteps, false);
      if (tag.exceeded) return { exceeded: true };
      if (tag.closed) tryCloseFrame(state, lt, tag, origIndex);
      state.cursor = tag.pos;
      return { handled: true };
    }
  }
  if ((nextCode === 112 || nextCode === 80) && matchesIgnoreCaseAt(input, lt + 1, 'private')) {
    const after = lt + 8;
    const nextCh = after < len ? input[after] : '';
    if (after === len || nextCh === '>' || nextCh === '/' || isAsciiWhitespace(nextCh)) {
      const tag = scanTagEnd(input, after, stepsRef, maxSteps, true);
      if (tag.exceeded) return { exceeded: true };
      handleOpenPrivate(state, lt, tag, origIndex);
      return { handled: true };
    }
  }
  return { handled: false };
}

function runPrivateScrubPass(input, origIndex, stepsRef, maxSteps) {
  const state = {
    input,
    charsOut: [],
    idxOut: [],
    keepStart: 0,
    stack: [],
    cursor: 0,
    removed: false,
    removedClosed: false,
  };
  while (state.cursor < input.length) {
    if (++stepsRef.count > maxSteps) return { ok: false, truncated: true };
    const lt = input.indexOf('<', state.cursor);
    if (lt === -1) break;
    const step = tryProcessTagAt(state, origIndex, lt, stepsRef, maxSteps);
    if (step.exceeded) return { ok: false, truncated: true };
    if (!step.handled) state.cursor = lt + 1;
  }
  if (state.stack.length === 0 && state.keepStart !== -1) {
    appendRange(state.charsOut, state.idxOut, input, origIndex, state.keepStart, input.length);
  } else if (state.stack.length > 0) {
    state.removed = true;
  }
  return {
    ok: true,
    removed: state.removed,
    removedClosed: state.removedClosed,
    text: state.charsOut.join(''),
    origIndex: Int32Array.from(state.idxOut),
  };
}

export function stripPrivateTags(input, options = {}) {
  if (typeof input !== 'string') return { text: '', ok: false, truncated: false };
  if (input.length === 0) return { text: '', ok: true, truncated: false };
  const maxChars = options.maxChars ?? CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS;
  if (options.maxSteps === undefined && input.length > maxChars) {
    return { text: '', ok: false, truncated: true };
  }
  const maxSteps =
    options.maxSteps ?? Math.min(input.length * 4 + 64, CLAUDE_MEM_DEFAULT_MAX_SCAN_STEPS);
  const maxPasses = options.maxPasses ?? CLAUDE_MEM_MAX_SCRUB_PASSES;
  const stepsRef = { count: 0 };
  let current = input;
  let origIndex = new Int32Array(input.length);
  for (let i = 0; i < input.length; i += 1) origIndex[i] = i;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const res = runPrivateScrubPass(current, origIndex, stepsRef, maxSteps);
    if (!res.ok) return { text: '', ok: false, truncated: Boolean(res.truncated) };
    current = res.text;
    origIndex = res.origIndex;
    if (!current || !res.removedClosed) return { text: current, ok: true, truncated: false };
  }
  const finalCheck = runPrivateScrubPass(current, origIndex, stepsRef, maxSteps);
  if (!finalCheck.ok || finalCheck.removedClosed) {
    return { text: '', ok: false, truncated: Boolean(finalCheck.truncated), passExhausted: true };
  }
  return { text: finalCheck.text, ok: true, truncated: false };
}

export function redactClaudeMemSecrets(text) {
  let result = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

export function sanitizeClaudeMemText(text, options = {}) {
  const scrubbed = stripPrivateTags(text, options);
  if (!scrubbed.ok) {
    return {
      text: '',
      ok: false,
      truncated: Boolean(scrubbed.truncated),
      passExhausted: Boolean(scrubbed.passExhausted),
    };
  }
  return { text: redactClaudeMemSecrets(scrubbed.text), ok: true, truncated: false };
}

function sanitizeMetadataValue(value, seen, depth, options) {
  if (depth > 32) return { value: '[TRUNCATED]', ok: true };
  if (typeof value === 'string') {
    const cleaned = sanitizeClaudeMemText(value, options);
    return cleaned.ok
      ? { value: cleaned.text, ok: true }
      : { value: undefined, ok: false, truncated: cleaned.truncated };
  }
  if (value === null || typeof value !== 'object') return { value, ok: true };
  if (seen.has(value)) return { value: '[CIRCULAR]', ok: true };
  seen.add(value);
  if (Array.isArray(value)) {
    const next = [];
    for (const item of value) {
      const cleaned = sanitizeMetadataValue(item, seen, depth + 1, options);
      if (!cleaned.ok) return cleaned;
      next.push(cleaned.value);
    }
    return { value: next, ok: true };
  }
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(value)) {
    const cleanedKey = sanitizeClaudeMemText(rawKey, options);
    if (!cleanedKey.ok) return { value: undefined, ok: false, truncated: cleanedKey.truncated };
    const cleanedVal = sanitizeMetadataValue(rawVal, seen, depth + 1, options);
    if (!cleanedVal.ok) return cleanedVal;
    out[cleanedKey.text] = cleanedVal.value;
  }
  return { value: out, ok: true };
}

export function sanitizeClaudeMemMetadata(metadata, options = {}) {
  const cleaned = sanitizeMetadataValue(metadata, new WeakSet(), 0, options);
  if (!cleaned.ok || !isRecord(cleaned.value)) {
    return { metadata: {}, ok: false, truncated: Boolean(cleaned.truncated) };
  }
  return { metadata: cleaned.value, ok: true, truncated: false };
}

export function filterByClaudeMemProject(items, project) {
  return items.filter(
    (item) => isRecord(item) && typeof item.project === 'string' && item.project === project
  );
}

function stepJsonSafety(state, ch, maxDepth, maxIntDigits) {
  if (state.inString) {
    if (state.escaped) state.escaped = false;
    else if (ch === '\\') state.escaped = true;
    else if (ch === '"') state.inString = false;
    return null;
  }
  if (ch === '"') {
    state.inString = true;
    state.inNumber = false;
    return null;
  }
  if (ch >= '0' && ch <= '9') {
    if (!state.inNumber) {
      state.inNumber = true;
      state.seenDec = false;
      state.digits = 1;
    } else if (!state.seenDec && ++state.digits > maxIntDigits) {
      return 'Claude-Mem JSON integer exceeds digit limit';
    }
    return null;
  }
  if (state.inNumber && (ch === '.' || ch === 'e' || ch === 'E')) {
    state.seenDec = true;
    return null;
  }
  state.inNumber = false;
  if (ch === '{' || ch === '[') {
    if (++state.depth > maxDepth) return 'Claude-Mem JSON exceeds maximum nesting depth';
  } else if (ch === '}' || ch === ']') {
    state.depth = Math.max(0, state.depth - 1);
  }
  return null;
}

export function parseSafeJson(
  rawText,
  { maxDepth = CLAUDE_MEM_MAX_JSON_DEPTH, maxIntDigits = CLAUDE_MEM_MAX_INT_DIGITS } = {}
) {
  if (!rawText.trim()) return { ok: true, data: {} };
  const state = {
    depth: 0,
    inString: false,
    escaped: false,
    digits: 0,
    inNumber: false,
    seenDec: false,
  };
  for (let i = 0; i < rawText.length; i += 1) {
    const err = stepJsonSafety(state, rawText[i], maxDepth, maxIntDigits);
    if (err) return { ok: false, error: err };
  }
  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return { ok: false, error: 'Claude-Mem returned malformed JSON' };
  }
}
