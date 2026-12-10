export const DEFAULT_CODEX_RETENTION = Object.freeze({
  enabled: false,
  maxIdleDays: 30,
  maxSessions: 100,
  minIdleMinutes: 60,
});

const PREFIX = 'sessionRetention.codex';
const FIELDS = Object.keys(DEFAULT_CODEX_RETENTION);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const atLeast = (n, min) => Number.isSafeInteger(n) && n >= min;
const validators = {
  enabled: [(v) => typeof v === 'boolean', 'a boolean'],
  maxIdleDays: [(v) => v === null || atLeast(v, 1), 'a positive safe integer or null'],
  maxSessions: [(v) => v === null || atLeast(v, 1), 'a positive safe integer or null'],
  minIdleMinutes: [(v) => atLeast(v, 0), 'a non-negative safe integer'],
};

export function isGlobalRetentionScope(scope) {
  return scope === 'legacy_global' || scope === 'global';
}

export function mergeRetentionLayer(
  policy,
  layer,
  { scope, filePath, overrides, keys, retention }
) {
  if (!Object.hasOwn(layer, 'sessionRetention')) return;
  const group = layer.sessionRetention;
  const fields = isObject(group?.codex) ? Object.keys(group.codex) : [];
  if (!isGlobalRetentionScope(scope) && scope !== 'explicit') {
    const ignored = fields.length ? fields.map((k) => `${PREFIX}.${k}`) : ['sessionRetention'];
    retention.ignored.push(...ignored.map((key) => ({ key, scope, source: filePath })));
    return;
  }

  const errors = scope === 'explicit' ? retention.explicitErrors : retention.trustedErrors;
  if (!isObject(group) || (Object.hasOwn(group, 'codex') && !isObject(group.codex))) {
    errors.push(`${filePath}: ${PREFIX} must be an object`);
    return;
  }
  for (const key of FIELDS) {
    if (!fields.includes(key)) continue;
    const value = group.codex[key];
    const dotted = `${PREFIX}.${key}`;
    const [valid, expected] = validators[key];
    if (!valid(value)) {
      errors.push(`${filePath}: ${dotted} must be ${expected}`);
      continue;
    }
    policy[key] = value;
    overrides[dotted] = { value, source: filePath, scope };
    keys.push(dotted);
  }
}

export function validateRetentionLimits(policy, errors) {
  if (policy.enabled && policy.maxIdleDays === null && policy.maxSessions === null) {
    errors.push(`${PREFIX} requires maxIdleDays or maxSessions when enabled`);
  }
}
