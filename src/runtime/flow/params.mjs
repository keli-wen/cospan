// Flow progressive-disclosure metadata (`export const meta`) and `--param k=v` handling.

export const PARAM_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDefaultScalar(value, key, flowFile) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  throw new Error(
    `Invalid default for param "${key}" in "${flowFile}": expected string, number, or boolean.`
  );
}

function normalizeParamDef(key, raw, flowFile) {
  if (!PARAM_KEY_RE.test(key)) {
    throw new Error(
      `Invalid param name "${key}" in "${flowFile}" (allowed: letters, digits, "_", ".", "-").`
    );
  }
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
    return { default: String(raw), description: '', required: false };
  }
  if (!isPlainObject(raw)) {
    throw new Error(
      `Invalid definition for param "${key}" in "${flowFile}": expected default value or object.`
    );
  }
  const def = { description: '', required: Boolean(raw.required) };
  if (raw.default !== undefined) {
    def.default = normalizeDefaultScalar(raw.default, key, flowFile);
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      throw new Error(`Param "${key}" description in "${flowFile}" must be a string.`);
    }
    def.description = raw.description.trim();
  }
  return def;
}

export function normalizeFlowMeta(rawMeta, flowFile = 'flow') {
  if (rawMeta === undefined || rawMeta === null) return null;
  if (!isPlainObject(rawMeta)) {
    throw new Error(`Flow module "${flowFile}" exported invalid \`meta\`: expected an object.`);
  }
  const description = typeof rawMeta.description === 'string' ? rawMeta.description.trim() : '';
  const guidance = typeof rawMeta.guidance === 'string' ? rawMeta.guidance.trim() : '';
  if (rawMeta.description !== undefined && typeof rawMeta.description !== 'string') {
    throw new Error(`Flow \`meta.description\` in "${flowFile}" must be a string.`);
  }
  if (rawMeta.guidance !== undefined && typeof rawMeta.guidance !== 'string') {
    throw new Error(`Flow \`meta.guidance\` in "${flowFile}" must be a string.`);
  }
  let params = null;
  if (rawMeta.params !== undefined) {
    if (!isPlainObject(rawMeta.params)) {
      throw new Error(`Flow \`meta.params\` in "${flowFile}" must be a plain object.`);
    }
    params = {};
    for (const [key, val] of Object.entries(rawMeta.params)) {
      params[key] = normalizeParamDef(key, val, flowFile);
    }
  }
  return { description, guidance, params };
}

export function parseParamArgs(rawItems) {
  if (!rawItems || rawItems.length === 0) return {};
  const parsed = {};
  for (const raw of rawItems) {
    const token = String(raw ?? '');
    const eq = token.indexOf('=');
    if (eq <= 0) {
      throw new Error(`invalid --param "${token}": expected "<key>=<value>"`);
    }
    const key = token.slice(0, eq).trim();
    const val = token.slice(eq + 1);
    if (!PARAM_KEY_RE.test(key)) {
      throw new Error(`invalid --param key "${key}" (allowed: letters, digits, "_", ".", "-")`);
    }
    if (Object.prototype.hasOwnProperty.call(parsed, key)) {
      throw new Error(`duplicate --param key "${key}"`);
    }
    parsed[key] = val;
  }
  return parsed;
}

export function resolveFlowParams(meta, overrides = {}) {
  const safeOverrides = isPlainObject(overrides) ? overrides : {};
  const declared = meta?.params || null;
  const resolved = {};

  if (!declared) {
    for (const [key, val] of Object.entries(safeOverrides)) {
      if (!PARAM_KEY_RE.test(key)) {
        throw new Error(`invalid flow param key "${key}"`);
      }
      resolved[key] = String(val);
    }
    return Object.freeze(resolved);
  }

  const allowed = Object.keys(declared);
  for (const key of Object.keys(safeOverrides)) {
    if (!Object.prototype.hasOwnProperty.call(declared, key)) {
      const hint = allowed.length ? ` (declared: ${allowed.join(', ')})` : ' (flow declares none)';
      throw new Error(`unknown flow param "${key}"${hint}`);
    }
  }

  for (const [key, def] of Object.entries(declared)) {
    if (Object.prototype.hasOwnProperty.call(safeOverrides, key)) {
      resolved[key] = String(safeOverrides[key]);
    } else if (def.default !== undefined) {
      resolved[key] = def.default;
    } else if (def.required) {
      throw new Error(`missing required flow param "${key}" (pass --param ${key}=<value>)`);
    }
  }
  return Object.freeze(resolved);
}

export function formatFlowListLine(flow) {
  const note = flow.shadowed ? ' (shadowed by workspace)' : '';
  if (flow.description) {
    return `${flow.name} [${flow.scope}] — ${flow.description}${note}`;
  }
  return `${flow.name} [${flow.scope}] -> ${flow.path}${note}`;
}

export function formatFlowInfo(info) {
  const lines = [`Flow: ${info.name} [${info.scope}]`, `Path: ${info.path}`];
  if (info.description) lines.push(`Description: ${info.description}`);
  if (info.guidance) {
    lines.push('', 'Guidance:', ...info.guidance.split(/\r?\n/u).map((l) => `  ${l}`));
  }
  const paramEntries = Object.entries(info.params || {});
  if (paramEntries.length > 0) {
    lines.push('', 'Params:');
    const width = Math.min(28, Math.max(...paramEntries.map(([k]) => k.length)));
    for (const [key, def] of paramEntries) {
      const tag =
        def.default !== undefined
          ? `default=${def.default}`
          : def.required
            ? 'required'
            : 'optional';
      const desc = def.description ? `  ${def.description}` : '';
      const padded = key.padEnd(width);
      lines.push(`  ${padded}  ${tag}${desc}`.trimEnd());
    }
    const sampleKey = paramEntries[0][0];
    lines.push(
      '',
      `Usage: cospan flow ${info.name} [--param ${sampleKey}=<value>] --prompt "<task>"`
    );
  }
  return lines.join('\n') + '\n';
}
