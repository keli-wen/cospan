export const LOOPBACK_NO_PROXY_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1']);

// Keep the winning spelling for child_process, but look up Windows keys without regard to case.
function mergeEnv(baseEnv, overrides, platform) {
  const entries = new Map();
  for (const source of [baseEnv, overrides]) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      const name = platform === 'win32' ? key.toUpperCase() : key;
      if (value === undefined) entries.delete(name);
      else entries.set(name, [key, value]);
    }
  }
  return entries;
}

function proxyFlags(entries) {
  const activeProxy = Array.from(entries.values()).some(
    ([key, value]) => /^(https?|all)_proxy$/i.test(key) && String(value).trim()
  );
  const optedOut = entries.get('COSPAN_LOOPBACK_NO_PROXY')?.[1] === '0';
  return { activeProxy, optedOut };
}

function noProxyValues(entries, overrides, platform) {
  const upper = String(entries.get('NO_PROXY')?.[1] ?? '');
  if (platform === 'win32') return [upper];
  const lower = String(entries.get('no_proxy')?.[1] ?? '');

  // An explicit flow setting, even an empty string, supersedes both inherited aliases.
  const hasUpper = overrides?.NO_PROXY !== undefined;
  const hasLower = overrides?.no_proxy !== undefined;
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
  platform = process.platform
) {
  const entries = mergeEnv(baseEnv, overrides, platform);
  const { activeProxy, optedOut } = proxyFlags(entries);
  if (activeProxy && !optedOut) {
    const [upper, lower] = noProxyValues(entries, overrides, platform);
    entries.set('NO_PROXY', ['NO_PROXY', extendNoProxy(upper)]);
    if (platform !== 'win32') entries.set('no_proxy', ['no_proxy', extendNoProxy(lower)]);
  }
  return Object.fromEntries(entries.values());
}

export function inspectProxyEnv(env = process.env, platform = process.platform) {
  const entries = mergeEnv(env, null, platform);
  const { activeProxy, optedOut } = proxyFlags(entries);
  if (!activeProxy) {
    return { activeProxy: false, missingLoopback: [], optedOut, needsHint: false };
  }
  const gaps = noProxyValues(entries, null, platform).flatMap(missingHosts);
  const missingLoopback = LOOPBACK_NO_PROXY_HOSTS.filter((host) => gaps.includes(host));
  const needsHint = !optedOut && missingLoopback.length > 0;
  return { activeProxy, missingLoopback, optedOut, needsHint };
}
