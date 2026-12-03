import { spawnSync } from 'node:child_process';
import { sh } from '../envelope.mjs';
import { repoRoot } from '../job-store.mjs';
import { excerpt } from '../observation.mjs';

const DEFAULT_MAX_DIFF_BYTES = 24 * 1024;
const MAX_MANIFEST_BYTES = 4 * 1024;

export function gitHeadSha(cwd) {
  const root = repoRoot(cwd);
  const r = sh('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root });
  return r.code === 0 && r.out ? r.out.trim() : null;
}

function parsePorcelainZ(raw) {
  const map = new Map();
  if (!raw) return map;
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const file = entry.slice(3);
    if (file) map.set(file, status);
    if (status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C') {
      i += 1;
    }
  }
  return map;
}

function gitStatusMap(root) {
  const r = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return (r.status ?? -1) === 0 ? parsePorcelainZ(r.stdout || '') : null;
}

// Deliberate simplicity: compares git HEAD + status without hashing every dirty file;
// agents inspect live git diffs on demand via baseHead.
export function captureGitBaseline(cwd) {
  const root = repoRoot(cwd);
  return {
    root,
    head: gitHeadSha(root),
    statusMap: gitStatusMap(root),
  };
}

function boundBlock(text, maxBytes, suffix) {
  if (!text) return '';
  const res = excerpt(text, maxBytes);
  return res.truncated ? `${res.text}\n${suffix}` : res.text;
}

function collectCommittedNameStatus(root, baseHead, currentHead, statusByFile) {
  if (!baseHead || !currentHead || currentHead === baseHead) return;
  const res = spawnSync(
    'git',
    ['--no-optional-locks', 'diff', '--name-status', '-z', baseHead, currentHead],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }
  );
  if ((res.status ?? -1) !== 0 || !res.stdout) return;
  const tokens = res.stdout.split('\0');
  for (let i = 0; i < tokens.length - 1;) {
    const status = tokens[i++];
    if (!status) continue;
    if (status.startsWith('R') || status.startsWith('C')) i += 1;
    const file = tokens[i++];
    if (file) statusByFile.set(file, `${status} ${file}`);
  }
}

function collectChangedStatusMap(cwd, baseline) {
  const root = baseline.root || repoRoot(cwd);
  const baseHead = baseline.head || null;
  const currentHead = gitHeadSha(root);
  const statusByFile = new Map();

  collectCommittedNameStatus(root, baseHead, currentHead, statusByFile);
  const beforeMap = baseline.statusMap instanceof Map ? baseline.statusMap : null;
  const afterMap = gitStatusMap(root);
  if (beforeMap && afterMap) {
    for (const [file, status] of afterMap) {
      if (beforeMap.get(file) !== status) {
        statusByFile.set(file, `${status.trim() || 'M'} ${file}`);
      }
    }
    for (const [file] of beforeMap) {
      if (!afterMap.has(file)) statusByFile.set(file, `reverted/cleaned ${file}`);
    }
  }
  return { root, baseHead, statusByFile };
}

export function collectGitManifest(cwd, baseline) {
  if (!baseline) return { baseHead: null, files: [], statusShort: '', diffStat: '' };
  const { root, baseHead, statusByFile } = collectChangedStatusMap(cwd, baseline);
  const files = [...statusByFile.keys()];
  const statusShort = boundBlock(
    [...statusByFile.values()].join('\n'),
    MAX_MANIFEST_BYTES,
    '... [status list truncated]'
  );
  let diffStat = '';
  if (baseHead && files.length > 0) {
    const res = sh('git', ['--no-optional-locks', 'diff', '--stat', baseHead, '--', ...files], {
      cwd: root,
    });
    if (res.code === 0 && res.out) {
      diffStat = boundBlock(res.out, MAX_MANIFEST_BYTES, '... [diff --stat truncated]');
    }
  }
  return { baseHead, files, statusShort, diffStat };
}

export function readGitDiff(cwd, baseHead, files, maxDiffBytes = DEFAULT_MAX_DIFF_BYTES) {
  if (!baseHead || !Array.isArray(files) || files.length === 0) return '';
  const root = repoRoot(cwd);
  const res = sh(
    'git',
    ['--no-optional-locks', 'diff', '--no-ext-diff', baseHead, '--', ...files],
    {
      cwd: root,
    }
  );
  if (res.code !== 0 || !res.out) return '';
  return boundBlock(res.out, maxDiffBytes, '... [diff truncated]');
}

export function collectGitFiles(cwd, baseline) {
  if (!baseline) return [];
  return [...collectChangedStatusMap(cwd, baseline).statusByFile.keys()];
}

export function collectGitDelta(cwd, baseline, maxDiffBytes = DEFAULT_MAX_DIFF_BYTES) {
  if (!baseline) return { files: [], diff: '' };
  const { root, baseHead, statusByFile } = collectChangedStatusMap(cwd, baseline);
  const files = [...statusByFile.keys()];
  return { files, diff: readGitDiff(root, baseHead, files, maxDiffBytes) };
}

function globToRegExp(pattern) {
  const normalized = String(pattern || '')
    .trim()
    .replaceAll('\\', '/');
  let regexStr = '^';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '*' && normalized[i + 1] === '*') {
      if (normalized[i + 2] === '/') {
        regexStr += '(?:.*/)?';
        i += 2;
      } else {
        regexStr += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      regexStr += '[^/]*';
    } else if (ch === '?') {
      regexStr += '[^/]';
    } else if ('\\^$+?.()|{}[]'.includes(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
  }
  return new RegExp(`${regexStr}$`, 'u');
}

export function matchesAnyGlob(files, patterns) {
  if (!Array.isArray(files) || !files.length) return false;
  const list = Array.isArray(patterns) ? patterns : [patterns];
  const regexes = list.filter(Boolean).map(globToRegExp);
  if (!regexes.length) return false;
  return files.some((f) => {
    const norm = String(f).replaceAll('\\', '/');
    return regexes.some((rx) => rx.test(norm));
  });
}
