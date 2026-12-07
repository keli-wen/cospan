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
    } else {
      // Keep the key even when its value uses unsupported YAML (e.g. a multiline !!js ref).
      fields.push([key, children.length ? undefined : parseScalar(value)]);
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

export const NATIVE_DSH_EFFORTS = new Set(['off', 'low', 'high', 'max']);

function isIdentifier(value) {
  return typeof value === 'string' && value.trim().length > 0 && !/!!js|:\/\/|[\r\n]/.test(value);
}

function isSettings(value) {
  return (
    value && typeof value === 'object' && !Array.isArray(value) && !Object.hasOwn(value, '__jsExpr')
  );
}

function isRoutingURL(value) {
  if (
    typeof value !== 'string' ||
    !/^https?:\/\/[^\s\\]+$/i.test(value) ||
    value.includes('!!js')
  ) {
    return false;
  }
  try {
    const url = new URL(value);
    // Query strings and fragments can carry opaque credentials under arbitrary names.
    return !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

// DSH resolves this name against its own credential store and launch environment.
const CREDENTIAL_REF = /^[A-Za-z_][A-Za-z0-9_]*$/;
const INLINE_CREDENTIAL =
  /^(?:api[-_]?key|(?:access|refresh)?[-_]?token|secret|password|authorization|bearer)$/i;

function credentialBindingError(config, baseURL) {
  if (Object.hasOwn(config, 'apiKeyEnv')) {
    if (typeof config.apiKeyEnv !== 'string' || !CREDENTIAL_REF.test(config.apiKeyEnv)) {
      return 'Cannot inherit DSH provider: apiKeyEnv must be a literal environment-variable name.';
    }
    if (Object.hasOwn(config, 'baseURL') && !baseURL) {
      return 'Cannot inherit DSH provider: baseURL cannot be preserved with apiKeyEnv.';
    }
  }
  // A custom header can supply authentication under any name, including on a default endpoint.
  const hasHeaders =
    Object.hasOwn(config, 'headers') &&
    (!isSettings(config.headers) || Object.keys(config.headers).length > 0);
  if (hasHeaders || Object.keys(config).some((key) => INLINE_CREDENTIAL.test(key))) {
    return (
      'Cannot inherit DSH provider with inline credentials or custom headers. ' +
      'Use a literal apiKeyEnv reference or configure the provider in the headless profile.'
    );
  }
  if (Object.hasOwn(config, 'baseURL') && !baseURL) {
    return 'Cannot inherit DSH provider: the configured baseURL cannot be preserved safely.';
  }
  return null;
}

function providerRouting(config, provider, selectedProvider) {
  const route = {};
  if (!isSettings(config)) return route;
  if (isRoutingURL(config.baseURL)) route.baseURL = config.baseURL;
  const error = credentialBindingError(config, route.baseURL);
  if (error) {
    // If the native profile could not resolve its provider, this route might still be selected.
    if (!selectedProvider || provider === selectedProvider) throw new Error(error);
    return null;
  }
  if (Object.hasOwn(config, 'apiKeyEnv')) route.apiKeyEnv = config.apiKeyEnv;
  if (isIdentifier(config.api)) route.api = config.api;
  if (Array.isArray(config.models)) {
    const models = [];
    for (const model of config.models) {
      if (!isSettings(model) || !isIdentifier(model.id)) continue;
      const entry = { id: model.id };
      for (const key of ['contextWindow', 'maxTokens']) {
        if (Number.isSafeInteger(model[key])) entry[key] = model[key];
      }
      models.push(entry);
    }
    if (models.length) route.models = models;
  }
  return route;
}

function routingConfig(id, config, selectedProvider) {
  if (id === 'agent-default-model') {
    const model = modelFromDshConfig(config);
    if (!model) return {};
    if (NATIVE_DSH_EFFORTS.has(config.reasoningEffort)) {
      model.reasoningEffort = config.reasoningEffort;
    }
    return model;
  }
  // The official adapter registers deepseek-official under the llm-deepseek plugin id.
  if (id !== 'llm-pi-ai') {
    const provider = id === 'llm-deepseek' ? 'deepseek-official' : id.slice('llm-'.length);
    return providerRouting(config, provider, selectedProvider);
  }
  const providers = [];
  if (isSettings(config) && isSettings(config.providers)) {
    for (const [provider, value] of Object.entries(config.providers)) {
      if (!isIdentifier(provider)) continue;
      const settings = providerRouting(value, provider, selectedProvider);
      if (settings && Object.keys(settings).length) providers.push([provider, settings]);
    }
  }
  return providers.length ? { providers: Object.fromEntries(providers) } : {};
}

export function inheritedDshPatch(entry, selectedProvider) {
  const config = routingConfig(entry.id, entry.config, selectedProvider);
  if (!config) return null;
  const patch = { id: entry.id };
  if (Object.keys(config).length) patch.config = config;
  if (typeof entry.disabled === 'boolean') patch.disabled = entry.disabled;
  return patch.config || patch.disabled !== undefined ? patch : null;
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
    if (id !== 'agent-default-model' && !(id.startsWith('llm-') && isIdentifier(id))) continue;
    const patch = indexed.get(id) || { id };
    if (Object.hasOwn(entry, 'config')) patch.config = entry.config;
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
  if (!isSettings(config)) return null;
  const { provider, model } = config;
  if (!isIdentifier(provider) || !isIdentifier(model)) return null;
  return { provider, model };
}

export function extractDshAgentDefaultModelFromText(text) {
  const entries = parsePatchList(String(text || ''));
  const entry = entries?.findLast((item) => item?.id === 'agent-default-model');
  return modelFromDshConfig(entry?.config);
}
