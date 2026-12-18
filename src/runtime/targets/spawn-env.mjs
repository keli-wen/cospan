export const LOOPBACK_NO_PROXY_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1']);

const PROXY_ALIASES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'];

// An inherited POSIX alias (even empty) blocks both fallback spellings.
function proxyDefaults(defaults, ...higherLayers) {
  if (!defaults) return defaults;
  const result = { ...defaults };
  for (const upper of PROXY_ALIASES) {
    const lower = upper.toLowerCase();
    if (!higherLayers.some((env) => env?.[upper] != null || env?.[lower] != null)) continue;
    delete result[upper];
    delete result[lower];
  }
  return result;
}

// Keep the winning spelling for child_process, but look up Windows keys without regard to case.
function mergeEnv(baseEnv, overrides, platform, options) {
  const { defaultEnv, targetDefaultEnv, env, targetEnv } = options;
  const defaults =
    platform === 'win32'
      ? [defaultEnv, targetDefaultEnv]
      : [
          proxyDefaults(defaultEnv, targetDefaultEnv, baseEnv),
          proxyDefaults(targetDefaultEnv, baseEnv),
        ];
  const entries = new Map();
  function apply(source, allowUnset) {
    if (!source) return;
    for (const [key, value] of Object.entries(source)) {
      const name = platform === 'win32' ? key.toUpperCase() : key;
      if (value != null) entries.set(name, [key, value]);
      else if (allowUnset) entries.delete(name);
    }
  }
  for (const source of [...defaults, baseEnv]) apply(source, false);
  for (const source of [env, targetEnv, overrides]) apply(source, true);
  return entries;
}

function proxyFlags(entries) {
  const activeProxy = Array.from(entries.values()).some(
    ([key, value]) => /^(https?|all)_proxy$/i.test(key) && String(value).trim()
  );
  const optedOut = entries.get('COSPAN_LOOPBACK_NO_PROXY')?.[1] === '0';
  return { activeProxy, optedOut };
}

function noProxyValues(entries, overrides, platform, options) {
  const upper = String(entries.get('NO_PROXY')?.[1] ?? '');
  if (platform === 'win32') return [upper];
  const lower = String(entries.get('no_proxy')?.[1] ?? '');

  // The highest explicit setting, even an empty string, supersedes inherited aliases.
  const explicit = [overrides, options.targetEnv, options.env].find(
    (source) => source?.NO_PROXY != null || source?.no_proxy != null
  );
  const hasUpper = explicit?.NO_PROXY != null && entries.has('NO_PROXY');
  const hasLower = explicit?.no_proxy != null && entries.has('no_proxy');
  if (hasUpper || hasLower) return [hasUpper ? upper : lower, hasLower ? lower : upper];
  return [upper.trim() ? upper : lower, lower.trim() ? lower : upper];
}

function missingHosts(value) {
  if (value.trim() === '*') return [];
  const tokens = new Set(value.split(',').map((token) => token.trim().toLowerCase()));
  return LOOPBACK_NO_PROXY_HOSTS.filter((host) => !tokens.has(host));
}

function extendNoProxy(value) {
  const missing = missingHosts(value);
  if (!missing.length) return value;
  const base = value.replace(/[,\s]+$/, '');
  return base.trim() ? [base, ...missing].join(',') : missing.join(',');
}

export function buildTargetEnv(
  baseEnv = process.env,
  overrides = null,
  platform = process.platform,
  options = {}
) {
  const entries = mergeEnv(baseEnv, overrides, platform, options);
  const { activeProxy, optedOut } = proxyFlags(entries);
  if (activeProxy && !optedOut) {
    const [upper, lower] = noProxyValues(entries, overrides, platform, options);
    entries.set('NO_PROXY', ['NO_PROXY', extendNoProxy(upper)]);
    if (platform !== 'win32') entries.set('no_proxy', ['no_proxy', extendNoProxy(lower)]);
  }
  return Object.fromEntries(entries.values());
}

export function inspectProxyEnv(env = process.env, platform = process.platform, options = {}) {
  const entries = mergeEnv(env, null, platform, options);
  const { activeProxy, optedOut } = proxyFlags(entries);
  if (!activeProxy) {
    return { activeProxy: false, missingLoopback: [], optedOut, needsHint: false };
  }
  const gaps = noProxyValues(entries, null, platform, options).flatMap(missingHosts);
  const missingLoopback = LOOPBACK_NO_PROXY_HOSTS.filter((host) => gaps.includes(host));
  const needsHint = !optedOut && missingLoopback.length > 0;
  return { activeProxy, missingLoopback, optedOut, needsHint };
}
