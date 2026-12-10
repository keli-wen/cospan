import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { realpathNative } from './config.mjs';
import { configuredSqliteHome } from './codex-home-config.mjs';

export function isFullyQualifiedCodexHome(value, platform = process.platform) {
  if (platform !== 'win32') return path.posix.isAbsolute(value);
  const win = value.replaceAll('/', '\\');
  if (/^\\\\\?\\/u.test(win)) {
    return /^(?:[a-z]:\\|UNC\\[^\\]+\\[^\\]+(?:\\|$)|Volume\{[^\\]+\}\\)/iu.test(win.slice(4));
  }
  return /^[a-z]:\\|^\\\\[^\\?.][^\\]*\\[^\\]+(?:\\|$)/iu.test(win);
}

export function normalizeCodexHomePath(value, platform = process.platform) {
  if (platform !== 'win32') return path.posix.normalize(value);
  const win = value.replaceAll('/', '\\');
  const normal = win.replace(/^\\\\\?\\UNC\\/iu, '\\\\').replace(/^\\\\\?\\(?=[a-z]:)/iu, '');
  const normalized = path.win32.normalize(normal);
  const root = path.win32.parse(normalized).root;
  return (
    normalized.length === root.length ? normalized : normalized.replace(/\\+$/u, '')
  ).toLowerCase();
}

function childEnvValue(env, name) {
  if (process.platform !== 'win32') return env[name];
  const key = Object.keys(env)
    .sort()
    .find((k) => k.toUpperCase() === name);
  return env[key];
}

export function codexHomeIdentity(directory) {
  const resolved = realpathNative(directory);
  const stat = fs.statSync(resolved, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n) {
    throw new Error('CODEX_HOME must be a directory with a verifiable identity');
  }
  const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  const normal = normalizeCodexHomePath(resolved);
  const key = `${normal}|${identity}`;
  return { path: resolved, key, identity };
}

export function effectiveCodexHomePaths(env, cwd) {
  const home = childEnvValue(env, 'CODEX_HOME') || path.join(os.homedir(), '.codex');
  const sqlite = childEnvValue(env, 'CODEX_SQLITE_HOME');
  return { home: path.resolve(cwd, home), sqlite: sqlite ? path.resolve(cwd, sqlite) : null };
}

export function resolveCodexHome(env, cwd) {
  const { home, sqlite } = effectiveCodexHomePaths(env, cwd);
  const identity = codexHomeIdentity(home);
  if (sqlite !== null && !sameCodexHome(identity, codexHomeIdentity(sqlite))) {
    throw new Error('split CODEX_SQLITE_HOME is unsupported for Codex session retention');
  }
  verifyStorageRoots(identity);
  return identity;
}

export function sameCodexHome(a, b) {
  return a.key === b.key && a.identity === b.identity;
}

export function verifyCodexHome(recorded) {
  try {
    const current = codexHomeIdentity(recorded.path);
    if (sameCodexHome(recorded, current)) return current;
  } catch {}
  throw new Error(`recorded CODEX_HOME is missing or has changed identity: ${recorded.path}`);
}

function verifyRolloutRoot(home, name) {
  const directory = path.join(home.path, name);
  try {
    fs.lstatSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const resolved = codexHomeIdentity(directory);
  const relative = path.relative(home.path, resolved.path);
  const parts = relative.split(path.sep);
  const ancestor = parts.reduce((current) => path.dirname(current), resolved.path);
  if (
    !relative ||
    path.isAbsolute(relative) ||
    parts[0] === '..' ||
    !sameCodexHome(home, codexHomeIdentity(ancestor))
  ) {
    throw new Error(`Codex ${name} directory resolves outside the recorded CODEX_HOME`);
  }
}

function verifyStorageRoots(home) {
  const sqlite = configuredSqliteHome(home.path);
  if (sqlite !== null) {
    try {
      // Codex resolves relative TOML paths against the config file's directory.
      if (
        sqlite.startsWith('~') ||
        (path.parse(sqlite).root && !isFullyQualifiedCodexHome(sqlite))
      ) {
        throw new Error();
      }
      if (!sameCodexHome(home, codexHomeIdentity(path.resolve(home.path, sqlite)))) {
        throw new Error();
      }
    } catch {
      throw new Error('config.toml sqlite_home does not resolve to the recorded CODEX_HOME');
    }
  }
  for (const name of ['sessions', 'archived_sessions']) verifyRolloutRoot(home, name);
}

export function verifyCodexStorage(recorded) {
  const home = verifyCodexHome(recorded);
  verifyStorageRoots(home);
  return home;
}

export function pinCodexHomeEnv(env, home) {
  const pinned = { ...env };
  for (const key of Object.keys(pinned)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (name === 'CODEX_HOME' || name === 'CODEX_SQLITE_HOME') delete pinned[key];
  }
  return { ...pinned, CODEX_HOME: home.path, CODEX_SQLITE_HOME: home.path };
}
