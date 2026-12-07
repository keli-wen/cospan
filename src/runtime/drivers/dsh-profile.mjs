import fs from 'node:fs';
import path from 'node:path';

// Desktop emits block mappings and sequences. Decode that subset and JSON flow values as data.
// Leave other YAML syntax (including Cordis expressions, anchors and block scalars) to dsh.
function parseScalar(text) {
  text = text.trim();
  try {
    return JSON.parse(text);
  } catch {}
  const quoted = /^('(?:[^']|'')*'|"(?:[^"\\]|\\.)*")(?:\s+#.*)?$/.exec(text);
  if (quoted) {
    if (text[0] === "'") return quoted[1].slice(1, -1).replaceAll("''", "'");
    try {
      return JSON.parse(quoted[1]);
    } catch {
      return undefined;
    }
  }
  const plain = text.replace(/(?:^|\s+)#.*$/, '').trim();
  if (!plain || /^[!&*|>{[\]}"'%@`]/.test(plain) || /:\s/.test(plain)) return undefined;
  if (plain !== text) return parseScalar(plain);
  return plain === '~' ? null : plain;
}

const ITEM = /^-(?:\s|$)/;
const FIELD = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[\w.$/-]+):(?:\s+(.*)|$)/;

// Split on siblings, keeping indented children (and YAML's unindented list values) together.
function parseBlock(lines) {
  const indent = lines[0].search(/\S/);
  const list = ITEM.test(lines[0].slice(indent));
  const items = [];
  const fields = [];
  for (let i = 0; i < lines.length;) {
    const head = lines[i++].slice(indent);
    const start = i;
    while (i < lines.length) {
      const depth = lines[i].search(/\S/);
      if (depth < indent || (depth === indent && (list || !ITEM.test(lines[i].trimStart())))) break;
      i++;
    }
    const children = lines.slice(start, i);
    if (list) {
      if (!ITEM.test(head)) return undefined;
      const rest = head.slice(1).trimStart();
      if (rest) children.unshift(' '.repeat(indent + head.length - rest.length) + rest);
      items.push(children.length ? parseBlock(children) : null);
      continue;
    }
    const field = FIELD.exec(head);
    if (!field) return lines.length === 1 ? parseScalar(head) : undefined;
    const key = parseScalar(field[1]);
    if (typeof key !== 'string') return undefined;
    const value = field[2]?.trim();
    if (!value || value.startsWith('#')) {
      fields.push([key, children.length ? parseBlock(children) : null]);
    } else if (!children.length) {
      fields.push([key, parseScalar(value)]);
    }
  }
  return list ? items : Object.fromEntries(fields);
}

function parsePatchList(raw) {
  try {
    const json = JSON.parse(raw);
    return Array.isArray(json) ? json : null;
  } catch {}
  const lines = raw
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:#.*)?$|^(?:---|\.\.\.)\s*$/.test(line));
  if (!lines.length) return [];
  const entries = parseBlock(lines);
  return Array.isArray(entries) ? entries : null;
}

function safeValue(value) {
  if (typeof value === 'string') return value.includes('!!js') ? undefined : value;
  if (!value || typeof value !== 'object') return value;
  if (Object.hasOwn(value, '__jsExpr')) return undefined;
  if (Array.isArray(value)) return value.map(safeValue).filter((item) => item !== undefined);
  const fields = [];
  for (const [key, child] of Object.entries(value)) {
    if (/api[-_]?key|token|secret|password|authorization|bearer|!!js/i.test(key)) {
      if (!(key === 'maxTokens' && typeof child === 'number')) continue;
    }
    const safe = safeValue(child);
    if (safe !== undefined) fields.push([key, safe]);
  }
  return Object.fromEntries(fields);
}

// Keep selectors even when there is no safe config to copy: an explicit id owns its whole entry.
function indexProfile(entries, explicit) {
  if (!entries) return null;
  const indexed = new Map();
  for (const entry of entries) {
    if (Array.isArray(entry?.insert)) {
      if (explicit) {
        for (const [id, item] of indexProfile(entry.insert, false)) indexed.set(id, item);
      }
      continue;
    }
    if (typeof entry?.id !== 'string') {
      if (explicit) return null;
      continue;
    }
    const { id } = entry;
    if (id !== 'agent-default-model' && !(id.startsWith('llm-') && safeValue(id))) continue;
    const patch = indexed.get(id) || { id };
    if (Object.hasOwn(entry, 'config')) patch.config = safeValue(entry.config);
    if (typeof entry.disabled === 'boolean') patch.disabled = entry.disabled;
    indexed.set(id, patch);
  }
  return indexed;
}

export function readDshProfilePatch(home, profile) {
  const dir = profile ? path.join(home, 'profiles', profile) : home;
  try {
    const entries = parsePatchList(fs.readFileSync(path.join(dir, 'cordis.patch.yml'), 'utf8'));
    return indexProfile(entries, !profile || profile === 'headless');
  } catch (error) {
    return error.code === 'ENOENT' ? undefined : null;
  }
}

export function modelFromDshConfig(config) {
  const { provider, model } = config || {};
  if (![provider, model].every((v) => typeof v === 'string' && v && safeValue(v))) return null;
  return { provider, model };
}

export function extractDshAgentDefaultModelFromText(text) {
  const entries = parsePatchList(String(text || ''));
  const entry = entries?.findLast((item) => item?.id === 'agent-default-model');
  return modelFromDshConfig(entry?.config);
}
