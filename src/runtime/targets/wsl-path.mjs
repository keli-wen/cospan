import path from 'node:path';

// Windows reaches a WSL distribution through `\\wsl.localhost\<distro>\...` (Windows 11 and
// recent Windows 10) or the legacy `\\wsl$\<distro>\...` share. DSH sessions opened by
// `dsh-wsl-workspace` report their cwd in that form while cospan records Linux paths, so every
// path that decides where state lives must agree on one identity per workspace.
const WSL_UNC_RE = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(?:\\(.*))?$/iu;
const HOME_RE = /^\/home\/[^/]+(?:\/|$)/u;
const UNC_ROOT = '\\\\wsl.localhost\\';

function normalizeUncPath(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return '';
  // `fs.realpathSync.native` can hand back extended-length prefixes on Windows.
  const stripped = raw.replace(/^\\\\\?\\UNC\\?/iu, '\\\\').replace(/^\\\\\?\\/u, '');
  return stripped.replace(/\//gu, '\\');
}

export function parseWslUncPath(input) {
  const match = WSL_UNC_RE.exec(normalizeUncPath(input));
  if (!match) return null;
  const rest = (match[2] || '').replace(/\\+$/u, '').replace(/\\/gu, '/');
  return { distro: match[1], linuxPath: rest ? `/${rest}` : '/' };
}

export function toWslUncPath(distro, linuxPath) {
  const base = `${UNC_ROOT}${distro}`;
  const rel = String(linuxPath ?? '/')
    .replace(/^\/+/u, '')
    .replace(/\/+$/u, '')
    .replace(/\//gu, '\\');
  return rel ? `${base}\\${rel}` : base;
}

/** Linux path identity (what WSL-side cospan hashes) for a `\\wsl...` path, else `null`. */
export function wslPathIdentity(input) {
  const parsed = parseWslUncPath(input);
  return parsed ? path.posix.normalize(parsed.linuxPath) : null;
}

export function wslDistroOf(input) {
  return parseWslUncPath(input)?.distro ?? null;
}

export function wslUserHomeDir(linuxPath) {
  const value = path.posix.normalize(String(linuxPath || '/'));
  if (HOME_RE.test(value)) return value.split('/').slice(0, 3).join('/');
  if (value === '/root' || value.startsWith('/root/')) return '/root';
  return null;
}

/** `\\wsl.localhost\<distro>\<user>\.cospan` for a WSL workspace path, else `null`. */
export function wslHomeDir(input) {
  const parsed = parseWslUncPath(input);
  if (!parsed) return null;
  const home = wslUserHomeDir(parsed.linuxPath);
  return home ? toWslUncPath(parsed.distro, `${home}/.cospan`) : null;
}

/** State recorded inside WSL keeps Linux paths; this maps one back for host-side file access. */
export function wslFsPath(input, distro) {
  if (!distro || typeof input !== 'string' || !input.startsWith('/')) return input;
  return toWslUncPath(distro, path.posix.normalize(input));
}

/** Inverse of {@link wslFsPath}: never write `\\wsl...` paths into state owned by WSL. */
export function wslStatePath(input, distro) {
  const parsed = parseWslUncPath(input);
  if (!parsed) return input;
  if (distro && parsed.distro.toLowerCase() !== String(distro).toLowerCase()) return input;
  return path.posix.normalize(parsed.linuxPath);
}
