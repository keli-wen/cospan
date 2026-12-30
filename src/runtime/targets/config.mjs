import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { listActiveTargetSpecs } from './catalog.mjs';
import { applyEnvConfig, resolveGlobalTargetEnv } from './env-config.mjs';
import { wslHomeDir, wslPathIdentity } from './wsl-path.mjs';

export const MAX_RETAINED_JOBS = 200;

const NATIVE_INHERIT_DEFAULTS = Object.freeze({
  model: 'inherit',
  effort: 'inherit',
  askModel: 'inherit',
  askEffort: 'inherit',
});

function buildTargetCatalogConfig(specs) {
  const modelShortcuts = {};
  const efforts = {};
  const defaults = {};
  const mappings = {};
  for (const spec of specs) {
    const cfg = spec.config || {};
    modelShortcuts[spec.id] = [...(cfg.modelShortcuts || [])];
    if (cfg.efforts?.values?.length) {
      efforts[spec.id] = {
        values: [...cfg.efforts.values],
        ...(cfg.efforts.qualifier ? { qualifier: cfg.efforts.qualifier } : {}),
      };
    }
    defaults[spec.id] = structuredClone(cfg.defaults || NATIVE_INHERIT_DEFAULTS);
    mappings[spec.id] = structuredClone(cfg.mappings || {});
  }
  return { modelShortcuts, efforts, defaults, mappings };
}

const DERIVED_CATALOG_CONFIG = buildTargetCatalogConfig(listActiveTargetSpecs());

export const TARGET_MODEL_SHORTCUTS = DERIVED_CATALOG_CONFIG.modelShortcuts;
export const TARGET_EFFORTS = DERIVED_CATALOG_CONFIG.efforts;

export const BUILTIN_CONFIG = {
  permissions: 'unrestricted',
  updateCheck: true,
  maxRetainedJobs: MAX_RETAINED_JOBS,
  defaults: DERIVED_CATALOG_CONFIG.defaults,
  mappings: DERIVED_CATALOG_CONFIG.mappings,
};

export function cospanHomeDir() {
  return (
    process.env.COSPAN_HOME || process.env.COSPAN_CONFIG_DIR || path.join(os.homedir(), '.cospan')
  );
}

export const configDir = cospanHomeDir;

/**
 * Cospan home that owns the state of the given workspace(s). A Windows host session opened
 * through `dsh-wsl-workspace` reports a `\\wsl.localhost\<distro>\...` cwd while cospan inside
 * that distribution owns `~/.cospan` there, so state lookups must follow the distribution.
 */
export function cospanHomeDirFor(inputs) {
  if (process.env.COSPAN_HOME || process.env.COSPAN_CONFIG_DIR) return cospanHomeDir();
  for (const input of Array.isArray(inputs) ? inputs : [inputs]) {
    const home = wslHomeDir(input);
    if (home) return home;
  }
  return cospanHomeDir();
}

export function targetsFilePath() {
  return path.join(cospanHomeDir(), 'targets.json');
}

export function globalConfigFilePath() {
  return path.join(cospanHomeDir(), 'config.json');
}

export function realpathNative(targetPath) {
  return (fs.realpathSync.native || fs.realpathSync)(targetPath);
}

export function workspaceTrajectoryDir(workspaceRoot) {
  let canonical = workspaceRoot || process.cwd();
  try {
    canonical = realpathNative(canonical);
  } catch {}
  // Cospan running inside WSL hashed the Linux path. Reuse that identity from the host so a
  // `\\wsl.localhost\...` workspace resolves to the same `trajectories/<slug>-<hash>` directory
  // instead of an empty Windows-home twin.
  const identity = wslPathIdentity(canonical) ?? canonical;
  const baseSlug =
    (path.basename(identity) || 'workspace')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'workspace';
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 16);
  return path.join(cospanHomeDirFor(workspaceRoot), 'trajectories', `${baseSlug}-${hash}`);
}

export function trajectoryConfigFilePath(workspaceRoot) {
  return path.join(workspaceTrajectoryDir(workspaceRoot), 'config.json');
}

export function workspaceConfigCandidates(workspaceRoot) {
  if (!workspaceRoot) return [];
  return [
    path.join(workspaceRoot, '.cospan', 'config.json'),
    path.join(workspaceRoot, 'cospan.config.json'),
  ];
}

function isPermissionMode(value) {
  return value === 'restricted' || value === 'unrestricted';
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function retentionOverride(layer, scope) {
  // Only user-owned config can set the retention of persisted history.
  if (scope === 'workspace' || scope === 'explicit') return undefined;
  const limit = layer?.maxRetainedJobs;
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : undefined;
}

export function loadGlobalTargetEnv(target) {
  return resolveGlobalTargetEnv(readJsonIfExists(globalConfigFilePath()) || {}, target);
}

function mergeGroupWithProvenance({
  targetGroup,
  incomingGroup,
  prefix,
  filePath,
  scope,
  overrides,
  keys,
}) {
  if (!incomingGroup || typeof incomingGroup !== 'object') return;
  for (const [targetId, vals] of Object.entries(incomingGroup)) {
    if (!vals || typeof vals !== 'object' || Array.isArray(vals)) continue;
    targetGroup[targetId] = { ...(targetGroup[targetId] || {}), ...vals };
    for (const [k, v] of Object.entries(vals)) {
      const dotted = `${prefix}.${targetId}.${k}`;
      overrides[dotted] = { value: v, source: filePath, scope };
      keys.push(dotted);
    }
  }
}

function mergeConfigLayer(base, layer, { filePath, scope, overrides }) {
  if (!layer || typeof layer !== 'object') return { merged: base, keys: [] };
  const out = structuredClone(base);
  const keys = [];
  if (isPermissionMode(layer.permissions)) {
    out.permissions = layer.permissions;
    overrides.permissions = { value: layer.permissions, source: filePath, scope };
    keys.push('permissions');
  }
  if (typeof layer.updateCheck === 'boolean') {
    out.updateCheck = layer.updateCheck;
    overrides.updateCheck = { value: layer.updateCheck, source: filePath, scope };
    keys.push('updateCheck');
  }
  const retention = retentionOverride(layer, scope);
  if (retention !== undefined) {
    out.maxRetainedJobs = retention;
    overrides.maxRetainedJobs = { value: retention, source: filePath, scope };
    keys.push('maxRetainedJobs');
  }
  mergeGroupWithProvenance({
    targetGroup: out.defaults,
    incomingGroup: layer.defaults,
    prefix: 'defaults',
    filePath,
    scope,
    overrides,
    keys,
  });
  mergeGroupWithProvenance({
    targetGroup: out.mappings,
    incomingGroup: layer.mappings,
    prefix: 'mappings',
    filePath,
    scope,
    overrides,
    keys,
  });
  return { merged: out, keys };
}

function nonWorkspaceConfigCandidates(trajectoryConfigPath) {
  const useLegacy = !process.env.COSPAN_HOME && !process.env.COSPAN_CONFIG_DIR;
  const legacyXdgPath = useLegacy
    ? path.join(os.homedir(), '.config', 'cospan', 'config.json')
    : null;
  return [
    legacyXdgPath ? { scope: 'legacy_global', path: legacyXdgPath } : null,
    { scope: 'global', path: globalConfigFilePath() },
    trajectoryConfigPath ? { scope: 'trajectory', path: trajectoryConfigPath } : null,
  ].filter(Boolean);
}

export function loadJobRetentionLimit(trajectoryDir) {
  const candidates = nonWorkspaceConfigCandidates(path.join(trajectoryDir, 'config.json'));
  let limit = MAX_RETAINED_JOBS;
  for (const { scope, path: file } of candidates) {
    limit = retentionOverride(readJsonIfExists(file), scope) ?? limit;
  }
  return limit;
}

/**
 * Load effective configuration across:
 * built-in -> legacy global -> global -> trajectory -> workspace -> explicit `--config`.
 * Environment values are always redacted here. Use loadGlobalTargetEnv at spawn time.
 */
export function loadEffectiveConfig({
  workspaceRoot = process.cwd(),
  explicitConfigPath = null,
} = {}) {
  let merged = structuredClone(BUILTIN_CONFIG);
  const loadedFiles = [];
  const sources = [];
  const overrides = {};
  const warnings = [];

  const applyLayer = (scope, filePath, data) => {
    const res = mergeConfigLayer(merged, data, { filePath, scope, overrides });
    merged = res.merged;
    applyEnvConfig(merged, data, {
      scope,
      filePath,
      warnings,
      overrides,
      keys: res.keys,
    });
    loadedFiles.push(filePath);
    sources.push({ scope, path: filePath, keys: res.keys });
  };

  const trajectoryConfigPath = workspaceRoot ? trajectoryConfigFilePath(workspaceRoot) : null;
  for (const candidate of nonWorkspaceConfigCandidates(trajectoryConfigPath)) {
    const data = readJsonIfExists(candidate.path);
    if (data) applyLayer(candidate.scope, candidate.path, data);
  }

  for (const wsCandidate of workspaceConfigCandidates(workspaceRoot)) {
    const data = readJsonIfExists(wsCandidate);
    if (data) {
      applyLayer('workspace', wsCandidate, data);
      break;
    }
  }

  const explicit = explicitConfigPath || process.env.COSPAN_CONFIG || null;
  if (explicit) {
    const resolved = path.resolve(explicit);
    const data = readJsonIfExists(resolved);
    if (!data) throw new Error(`cannot read or parse config file: ${resolved}`);
    applyLayer('explicit', resolved, data);
  }

  return { config: merged, loadedFiles, sources, overrides, warnings };
}

export function resolveEffectivePermissions(
  config,
  targetId,
  { restricted = false, unrestricted = false } = {}
) {
  if (restricted) return 'restricted';
  if (unrestricted) return 'unrestricted';
  const targetPerm = targetId ? config?.defaults?.[targetId]?.permissions : null;
  if (isPermissionMode(targetPerm)) return targetPerm;
  if (isPermissionMode(config?.permissions)) return config.permissions;
  return 'unrestricted';
}

export function ensureDefaultGlobalConfig() {
  const file = globalConfigFilePath();
  if (fs.existsSync(file)) return { path: file, created: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{}\n');
  return { path: file, created: true };
}

export function writeConfigTemplate(targetFile) {
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  fs.writeFileSync(targetFile, '{}\n');
  return targetFile;
}

function resolvePriorEffortInput(adapter, prior) {
  const priorEffortInherit = prior.effort_inherit ?? (adapter.id !== 'agy' && prior.effort == null);
  if (priorEffortInherit) return 'inherit';
  return prior.effort || undefined;
}

export function resolveJobModelAndEffort({ adapter, model, effort, config, prior = null }) {
  if (!prior) return adapter.resolveConfig({ kind: 'send', model, effort, config });
  const hasModel = model !== undefined;
  const hasEffort = effort !== undefined;
  if (hasModel && hasEffort) return adapter.resolveConfig({ kind: 'send', model, effort, config });
  if (!hasModel && !hasEffort) {
    return { model: prior.model ?? null, effort: prior.effort ?? null };
  }
  if (hasModel) {
    return adapter.resolveConfig({
      kind: 'send',
      model,
      effort: resolvePriorEffortInput(adapter, prior),
      config,
    });
  }
  const priorModelInherit = prior.model_inherit ?? prior.model == null;
  if (priorModelInherit) {
    const modelInput = adapter.id === 'agy' ? undefined : 'inherit';
    return adapter.resolveConfig({ kind: 'send', model: modelInput, effort, config });
  }
  if (adapter.id === 'agy') {
    return adapter.resolveConfig({ kind: 'send', model: prior.model, effort, config });
  }
  const effortOnly = adapter.resolveConfig({ kind: 'send', model: 'inherit', effort, config });
  return { model: prior.model, effort: effortOnly.effort };
}
