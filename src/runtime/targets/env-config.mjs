const ENV_FIELDS = ['defaultEnv', 'env'];

function requireRecord(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${path}: expected an object`);
  }
}

function validateVariable(field, path, key, value) {
  if (!key || key.includes('=') || key.includes('\0')) {
    throw new Error(`Invalid ${path} key: expected a nonempty name without "=" or NUL bytes`);
  }
  if (key.toUpperCase().startsWith('COSPAN_')) {
    throw new Error(`Invalid ${path} key ${JSON.stringify(key)}: COSPAN_* is reserved`);
  }
  if (value === null && field === 'env') return;
  if (typeof value !== 'string' || value.includes('\0')) {
    const type = field === 'env' ? 'a string or null' : 'a string';
    throw new Error(`Invalid ${path}.${key}: expected ${type} without NUL bytes`);
  }
}

// Visit only validated variable maps. Never include a value in an error or warning.
function visitBlock(field, block, visit) {
  requireRecord(block, field);
  for (const section of Object.keys(block)) {
    if (section !== 'shared' && section !== 'targets') {
      throw new Error(`Invalid ${field}: expected shared or targets`);
    }
    requireRecord(block[section], `${field}.${section}`);
  }
  function visitMap(path, vars) {
    for (const [key, value] of Object.entries(vars)) {
      validateVariable(field, path, key, value);
      visit?.(`${path}.${key}`, vars, key);
    }
  }
  if (block.shared) visitMap(`${field}.shared`, block.shared);
  for (const [target, vars] of Object.entries(block.targets || {})) {
    const path = `${field}.targets.${target}`;
    requireRecord(vars, path);
    visitMap(path, vars);
  }
}

export function applyEnvConfig(config, layer, { scope, filePath, warnings, overrides, keys }) {
  for (const field of ENV_FIELDS) {
    if (!Object.hasOwn(layer, field)) continue;
    if (scope !== 'global') {
      warnings.push({
        scope,
        source: filePath,
        key: field,
        message: `Ignored ${field} in ${scope} config. Only the user-global config can set it.`,
      });
      continue;
    }
    config[field] = layer[field];
    visitBlock(field, config[field], (path, vars, key) => {
      const value = vars[key] === null ? null : '[REDACTED]';
      overrides[path] = { value, source: filePath, scope };
      vars[key] = value;
      keys.push(path);
    });
  }
}

export function resolveGlobalTargetEnv(config, target) {
  for (const field of ENV_FIELDS) {
    if (Object.hasOwn(config, field)) visitBlock(field, config[field]);
  }
  return {
    defaultEnv: config.defaultEnv?.shared,
    targetDefaultEnv: config.defaultEnv?.targets?.[target],
    env: config.env?.shared,
    targetEnv: config.env?.targets?.[target],
  };
}
