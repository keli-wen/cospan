import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { BUILTIN_CONFIG, cospanHomeDir } from './config.mjs';
import { resolveTargetBinary } from './targets.mjs';

export const MODEL_TARGETS = ['agy', 'codex', 'dsh', 'claude'];
export const MODELS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const MODELS_PROBE_TIMEOUT_MS = 20 * 1000;
export const MODELS_CACHE_VERSION = 2;

const EFFORT_SUFFIX_RE = /^(.*)-(low|medium|high|xhigh)$/i;
const EFFORT_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const DSH_FALLBACK_EFFORTS = ['off', 'low', 'high', 'max'];
// Where a target's model list comes from decides whether it may be cached: a network probe
// costs seconds, while local config is cheap to re-read and the owning app can rewrite it
// under us (magpie regenerates the codex catalog in place), so those are always read live.
const MODEL_SOURCES = { agy: 'probe', codex: 'files', dsh: 'files', claude: 'files' };

export function modelsCachePath() {
  return path.join(cospanHomeDir(), 'models-cache.json');
}

function sortEfforts(list) {
  const unique = [...new Set((list || []).filter(Boolean).map((e) => String(e).toLowerCase()))];
  return unique.sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
}

function cleanScalar(raw) {
  return String(raw || '')
    .replace(/\s+#.*$/u, '')
    .trim()
    .replace(/^["']|["']$/gu, '');
}

// `agy models` prints one line per model/effort pair: `<id>\t<label>`.
// Group the effort variants back into one picker entry per family.
export function parseAgyModels(stdout) {
  const grouped = new Map();
  for (const line of String(stdout || '').split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('\t')) continue;
    const [rawId, ...labelParts] = trimmed.split('\t');
    const id = rawId.trim();
    if (!id || /\s/u.test(id)) continue;
    const match = EFFORT_SUFFIX_RE.exec(id);
    const family = match ? match[1] : id;
    const label = labelParts.join(' ').trim() || family;
    if (!grouped.has(family)) {
      grouped.set(family, {
        id: family,
        label: label.replace(/\s*\((?:low|medium|high|xhigh)\)$/iu, '') || family,
        efforts: [],
      });
    }
    if (match) grouped.get(family).efforts.push(match[2]);
  }
  return [...grouped.values()].map((m) => ({ ...m, efforts: sortEfforts(m.efforts) }));
}

export function parseCodexModelsCache(raw) {
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return [];
  }
  const list = Array.isArray(parsed?.models) ? parsed.models : [];
  return list
    .filter((m) => m?.visibility !== 'hide')
    .map((m) => ({
      id: String(m?.slug || '').trim(),
      label: String(m?.display_name || m?.slug || '').trim(),
      efforts: CODEX_EFFORTS,
    }))
    .filter((m) => m.id);
}

// Profile patch layer shape:
//   models:
//     - id: group/deepseek-v4.1-flash
//       name: DeepSeek-V4.1-Flash · routing group
//       reasoningEfforts:
//         low: low
//         high: high
function createDshScanState() {
  return {
    models: [],
    defaultProvider: null,
    providersIndent: -1,
    currentProvider: null,
    entryProvider: null,
    modelsIndent: -1,
    effortIndent: -1,
    entry: null,
  };
}

function handleDshProviderLine(state, body, indent) {
  const defaultMatch = /^provider:\s*(.+)$/u.exec(body);
  if (defaultMatch) {
    if (!state.defaultProvider) state.defaultProvider = cleanScalar(defaultMatch[1]);
    return true;
  }
  if (/^providers:\s*$/u.test(body)) {
    state.providersIndent = indent;
    state.currentProvider = null;
    return true;
  }
  if (state.providersIndent >= 0 && indent === state.providersIndent + 2) {
    const keyMatch = /^([A-Za-z0-9._-]+):\s*$/u.exec(body);
    if (keyMatch) {
      state.currentProvider = keyMatch[1];
      return true;
    }
  }
  return false;
}

function handleDshModelLine(state, body, indent) {
  if (/^models:\s*$/u.test(body)) {
    state.modelsIndent = indent;
    state.entryProvider = state.currentProvider || state.defaultProvider;
    state.effortIndent = -1;
    state.entry = null;
    return;
  }
  if (state.modelsIndent < 0) return;
  if (indent <= state.modelsIndent) {
    state.modelsIndent = -1;
    state.effortIndent = -1;
    state.entry = null;
    return;
  }
  const idMatch = /^-\s*id:\s*(.+)$/u.exec(body);
  if (idMatch) {
    state.entry = {
      id: cleanScalar(idMatch[1]),
      label: cleanScalar(idMatch[1]),
      efforts: [],
      provider: state.entryProvider,
    };
    state.models.push(state.entry);
    state.effortIndent = -1;
    return;
  }
  if (!state.entry) return;
  if (state.effortIndent >= 0) {
    if (indent <= state.effortIndent) {
      state.effortIndent = -1;
      return;
    }
    const effortMatch = /^([A-Za-z0-9_-]+):/u.exec(body);
    if (effortMatch) state.entry.efforts.push(effortMatch[1]);
    return;
  }
  const nameMatch = /^name:\s*(.+)$/u.exec(body);
  if (nameMatch) {
    state.entry.label = cleanScalar(nameMatch[1]) || state.entry.id;
    return;
  }
  if (/^reasoningEfforts:\s*$/u.test(body)) state.effortIndent = indent;
}

export function parseDshProfileModels(yamlText) {
  const state = createDshScanState();
  for (const raw of String(yamlText || '').split(/\r?\n/u)) {
    const body = raw.trim();
    if (!body || body.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    if (handleDshProviderLine(state, body, indent)) continue;
    handleDshModelLine(state, body, indent);
  }
  const qualified = state.models.map((model) => {
    const prefix = model.provider || state.defaultProvider;
    return {
      id: prefix && !model.id.startsWith(`${prefix}/`) ? `${prefix}/${model.id}` : model.id,
      label: model.label,
      efforts: sortEfforts(model.efforts.length ? model.efforts : DSH_FALLBACK_EFFORTS),
    };
  });
  return { provider: state.defaultProvider, models: qualified };
}

export function effortsForTarget(target, modelId) {
  if (target === 'agy') {
    const match = EFFORT_SUFFIX_RE.exec(String(modelId || ''));
    const family = match ? match[1] : String(modelId || '');
    return /^gemini-4-(neon|hydrogen)$/iu.test(family)
      ? ['low', 'medium', 'high', 'xhigh']
      : ['low', 'medium', 'high'];
  }
  if (target === 'codex') return [...CODEX_EFFORTS];
  if (target === 'claude') return [...CLAUDE_EFFORTS];
  if (target === 'dsh') return [...DSH_FALLBACK_EFFORTS];
  return [];
}

function defaultRun(bin, args) {
  const res = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: MODELS_PROBE_TIMEOUT_MS,
    windowsHide: true,
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function dshHomeDir(home) {
  return process.env.DSH_HOME || path.join(home, '.dsh');
}

// Every place DSH keeps a provider catalog: the root patch plus each profile patch.
function dshConfigCandidates(home, readdir) {
  const root = dshHomeDir(home);
  const files = [path.join(root, 'cordis.patch.yml')];
  let profiles = [];
  try {
    profiles = readdir(path.join(root, 'profiles'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules')
      .map((entry) => entry.name)
      .sort();
  } catch {}
  for (const name of profiles) files.push(path.join(root, 'profiles', name, 'cordis.patch.yml'));
  return files;
}

function mergeModelLists(lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const model of list) {
      const existing = byId.get(model.id);
      if (!existing) {
        byId.set(model.id, { ...model, efforts: [...model.efforts] });
        continue;
      }
      existing.efforts = sortEfforts([...existing.efforts, ...model.efforts]);
    }
  }
  return [...byId.values()];
}

// DSH ships provider catalogs (deepseek-official and friends) inside the app bundle rather
// than in user config, so mirror the ids cospan itself already maps for this target.
function builtinDshModels() {
  const provider = BUILTIN_CONFIG.defaults?.dsh?.provider || 'deepseek-official';
  const models = [];
  for (const id of new Set(Object.values(BUILTIN_CONFIG.mappings?.dsh || {}))) {
    if (!id || id.includes('/')) continue;
    models.push({ id: `${provider}/${id}`, label: id, efforts: [...DSH_FALLBACK_EFFORTS] });
  }
  return models;
}

function probeDshModels(deps, readFile) {
  const found = [];
  const used = [];
  for (const file of dshConfigCandidates(deps.home, deps.readdir)) {
    try {
      const parsed = parseDshProfileModels(readFile(file));
      if (!parsed.models.length) continue;
      found.push(parsed.models);
      used.push(file);
    } catch {}
  }
  // Builtin providers live in the app bundle, so keep them even when config declares others.
  const models = mergeModelLists([...found, builtinDshModels()]);
  if (!models.length) {
    return {
      source: 'missing',
      models: [],
      warning: 'no dsh profile models found; using shortcuts',
    };
  }
  if (!found.length) {
    return {
      source: 'dsh builtin defaults',
      models,
      warning: 'no dsh profile models found; using builtin provider defaults',
    };
  }
  const source = used.length === 1 ? used[0] : `dsh profiles (${used.length} files)`;
  return { source, models };
}

function resolveCodexCatalogFile(codexHome, readFile) {
  try {
    const toml = readFile(path.join(codexHome, 'config.toml'));
    const match = /^\s*model_catalog_json\s*=\s*"([^"]+)"/mu.exec(toml);
    if (!match) return null;
    const raw = match[1].trim();
    return path.isAbsolute(raw) ? raw : path.join(codexHome, raw);
  } catch {
    return null;
  }
}

function claudeManagedSettingsPath(platform = process.platform) {
  if (platform === 'win32') {
    const base = process.env.ProgramData || 'C:\\ProgramData';
    return path.join(base, 'ClaudeCode', 'managed-settings.json');
  }
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  return '/etc/claude-code/managed-settings.json';
}

function builtinClaudeModels() {
  const models = [];
  for (const id of new Set(Object.values(BUILTIN_CONFIG.mappings?.claude || {}))) {
    if (!id) continue;
    models.push({ id, label: id, efforts: [...CLAUDE_EFFORTS] });
  }
  return models;
}

// Claude Code ships no model listing command: it takes aliases plus whatever
// `availableModels` permits in settings, so read those and keep the known aliases.
function probeClaudeModels(deps, readFile) {
  const files = [claudeManagedSettingsPath(), path.join(deps.home, '.claude', 'settings.json')];
  const declared = [];
  let current = null;
  for (const file of files) {
    try {
      const settings = JSON.parse(readFile(file));
      if (Array.isArray(settings.availableModels)) declared.push(...settings.availableModels);
      if (!current && typeof settings.model === 'string') current = settings.model;
    } catch {}
  }
  const fromSettings = declared
    .filter((id) => typeof id === 'string' && id.trim())
    .map((id) => ({ id: id.trim(), label: id.trim(), efforts: [...CLAUDE_EFFORTS] }));
  if (current) fromSettings.push({ id: current, label: current, efforts: [...CLAUDE_EFFORTS] });
  const models = mergeModelLists([fromSettings, builtinClaudeModels()]);
  return { source: fromSettings.length ? 'claude settings' : 'claude aliases', models };
}

// agy lists every variant it can run; when the probe cannot reach the service keep the
// families cospan already aliases so the picker still offers something usable.
function builtinAgyModels() {
  const models = [];
  for (const id of new Set(Object.values(BUILTIN_CONFIG.mappings?.agy || {}))) {
    const family = String(id).replace(EFFORT_SUFFIX_RE, '$1');
    models.push({ id: family, label: family, efforts: effortsForTarget('agy', family) });
  }
  return models;
}

// Codex has no model listing command: it runs whatever `model` in config.toml names, and
// keeps the official catalog cache only while no custom catalog is configured.
function readCodexConfiguredModel(codexHome, readFile) {
  try {
    const toml = readFile(path.join(codexHome, 'config.toml'));
    const match = /^\s*model\s*=\s*"([^"]+)"/mu.exec(toml);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function builtinCodexModels() {
  const models = [];
  for (const id of new Set(Object.values(BUILTIN_CONFIG.mappings?.codex || {}))) {
    if (!id) continue;
    models.push({ id, label: id, efforts: [...CODEX_EFFORTS] });
  }
  return models;
}

function probeTarget(target, deps) {
  const { home, resolveBinary, run, readFile } = deps;
  const binary = resolveBinary(target);
  if (target === 'agy') {
    const fallback = builtinAgyModels();
    if (!binary) {
      return { source: 'agy aliases', models: fallback, warning: 'agy binary not found' };
    }
    const res = run(binary, ['models']);
    const live = res.status === 0 ? parseAgyModels(res.stdout) : [];
    if (!live.length) {
      return { source: 'agy aliases', models: fallback, warning: 'agy models failed' };
    }
    // The probe is authoritative: merging cospan's alias families back in keeps
    // advertising families agy has already retired, which is exactly the drift the
    // picker must not show. The alias list is only a fallback for an unreachable probe.
    return { source: 'agy models', models: live };
  }
  if (target === 'codex') {
    const codexHome = path.join(home, '.codex');
    const configured = readCodexConfiguredModel(codexHome, readFile);
    const current = configured
      ? [{ id: configured, label: configured, efforts: [...CODEX_EFFORTS] }]
      : [];
    const candidates = [
      resolveCodexCatalogFile(codexHome, readFile),
      path.join(codexHome, 'models_cache.json'),
    ].filter(Boolean);
    for (const file of candidates) {
      try {
        const models = parseCodexModelsCache(readFile(file));
        if (!models.length) continue;
        return { source: file, models: mergeModelLists([models, current]) };
      } catch {}
    }
    const builtin = builtinCodexModels();
    if (builtin.length) {
      return {
        source: 'codex aliases',
        models: mergeModelLists([current, builtin]),
        warning: 'no codex model catalog found',
      };
    }
    return { source: 'missing', models: current, warning: 'no codex model catalog found' };
  }
  if (target === 'dsh') return probeDshModels(deps, readFile);
  if (target === 'claude') return probeClaudeModels(deps, readFile);
  return { source: 'unknown', models: [], warning: `unknown target "${target}"` };
}

function readCacheFile(cachePath, readFile) {
  try {
    const parsed = JSON.parse(readFile(cachePath));
    // A cache written by an older cospan can hold families the probe has since dropped.
    return parsed?.version === MODELS_CACHE_VERSION ? parsed : null;
  } catch {
    return null;
  }
}

function resolveDeps(deps) {
  return {
    home: deps.home || os.homedir(),
    resolveBinary: deps.resolveBinary || resolveTargetBinary,
    run: deps.run || defaultRun,
    readFile: deps.readFile || ((p) => fs.readFileSync(p, 'utf8')),
    readdir: deps.readdir || ((p, o) => fs.readdirSync(p, o)),
  };
}

export function discoverTargetModels(target, options = {}) {
  const {
    refresh = false,
    now = Date.now(),
    cachePath = modelsCachePath(),
    writeCache = true,
    deps = {},
  } = options;
  const resolved = resolveDeps(deps);
  const useCache = MODEL_SOURCES[target] === 'probe';
  const cached = useCache ? readCacheFile(cachePath, resolved.readFile) : null;
  const hit = cached?.targets?.[target];
  if (!refresh && hit && now - Number(hit.fetched_at || 0) < MODELS_CACHE_TTL_MS) {
    return { target, ...hit, cached: true };
  }
  const probed = probeTarget(target, resolved);
  const result = { target, ...probed, fetched_at: now, cached: false };
  if (writeCache && useCache) {
    // Drop entries a previous version may have cached for file-based targets.
    const kept = Object.fromEntries(
      Object.entries(cached?.targets || {}).filter(([id]) => MODEL_SOURCES[id] === 'probe')
    );
    const next = {
      version: MODELS_CACHE_VERSION,
      updated_at: new Date(now).toISOString(),
      targets: { ...kept },
    };
    next.targets[target] = result;
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify(next, null, 2) + '\n');
    } catch {}
  }
  return result;
}

export function discoverAllModels(options = {}) {
  const targets = options.targets || MODEL_TARGETS;
  const discovered = {};
  for (const target of targets) discovered[target] = discoverTargetModels(target, options);
  return { ok: true, generatedAt: new Date().toISOString(), targets: discovered };
}
