import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const MAX_DIRTY_STATUS_LINES = 100;
const MAX_DIRTY_STATUS_BYTES = 16 * 1024;
const MAX_HASH_FILE_BYTES = 16 * 1024 * 1024;
export const FOOTER_WARNING_HEADER = '[cospan warning]';
export const FOOTER_DELTA_HEADER = '[cospan workspace delta]';
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const DELIVERABLE_FOOTER_RE = new RegExp(
  `\\n\\n---\\n(?:${escapeRegex(FOOTER_DELTA_HEADER)}|` +
    `${escapeRegex(FOOTER_WARNING_HEADER)})[\\s\\S]*$`,
  'u'
);

export function stripDeliverableFooter(rawText) {
  return String(rawText || '')
    .replace(DELIVERABLE_FOOTER_RE, '')
    .trim();
}

export function formatStandingInstructions(instructions) {
  const trimmed = String(instructions || '').trim();
  return trimmed ? `[Standing Instructions]\n${trimmed}` : '';
}

export function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    ...opts,
  });
  return { code: r.status ?? -1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// Uses -uall so nested untracked files appear; revisit if huge untracked dirs stall status.
// Uses -z so names with spaces or non-ASCII characters are not quoted or escaped.
export function gitPorcelain(cwd) {
  const r = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return (r.status ?? -1) === 0 ? r.stdout || '' : null;
}

export function gitBranch(cwd) {
  const r = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd });
  return r.code === 0 && r.out ? r.out : 'none';
}

// `-z` records are `XY path`; a rename or copy is followed by its source path.
function parsePorcelain(porcelain) {
  const records = (porcelain || '').split('\0');
  const entries = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    const status = record.slice(0, 2);
    const from = /[RC]/u.test(status) ? records[++i] : null;
    entries.push({ status, file: record.slice(3), from });
  }
  return entries;
}

export function parsePorcelainPaths(porcelain) {
  return new Map(parsePorcelain(porcelain).map(({ file, status }) => [file, status]));
}

// A name with a line break or other control character must not spill onto its own line.
const showPath = (file) => (/\p{Cc}/u.test(file) ? JSON.stringify(file) : file);

export function formatDirtyContext(porcelain) {
  const lines = parsePorcelain(porcelain).map(
    ({ status, file, from }) => `${status} ${from ? `${showPath(from)} -> ` : ''}${showPath(file)}`
  );
  if (!lines.length) return '';
  const shown = [];
  let totalBytes = 0;
  for (const line of lines) {
    if (shown.length >= MAX_DIRTY_STATUS_LINES) break;
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
    if (totalBytes + lineBytes > MAX_DIRTY_STATUS_BYTES) break;
    shown.push(line);
    totalBytes += lineBytes;
  }
  const omitted = lines.length - shown.length;
  return (
    `Pre-existing dirty workspace paths (${lines.length} total` +
    (omitted > 0 ? `, ${omitted} omitted` : '') +
    `) — do not revert or touch unrelated edits:\n` +
    shown.map((l) => `  ${l}`).join('\n')
  );
}

export function dirtyFileSignature(root, relFile) {
  const absPath = path.join(root, relFile);
  try {
    const st = fs.lstatSync(absPath, { bigint: true });
    if (st.isSymbolicLink()) return `lnk:${fs.readlinkSync(absPath)}`;
    if (!st.isFile()) return `dir:${st.mode}:${st.mtimeNs}`;
    if (st.size <= BigInt(MAX_HASH_FILE_BYTES)) {
      const digest = createHash('sha1').update(fs.readFileSync(absPath)).digest('hex');
      return `sha1:${st.mode}:${digest}`;
    }
    return `stat:${st.mode}:${st.size}:${st.mtimeNs}`;
  } catch {
    return 'missing';
  }
}

// Returns a check for whether one of `files` changed content since this call.
export function trackFileContent(root, files) {
  const before = new Map(Array.from(files, (file) => [file, dirtyFileSignature(root, file)]));
  return (file) => before.has(file) && before.get(file) !== dirtyFileSignature(root, file);
}

/**
 * Compute working-tree changes between `before` and `after` porcelain outputs.
 * `isRewritten` finds files that changed while keeping the same status.
 */
export function computePorcelainDelta(before, after, isRewritten = () => false) {
  if (before === null || after === null) return [];
  const prev = parsePorcelainPaths(before);
  const next = parsePorcelainPaths(after);
  const changed = [];
  for (const [file, status] of next) {
    if (prev.get(file) !== status || isRewritten(file))
      changed.push(`${status.trim() || 'M'} ${showPath(file)}`);
  }
  for (const [file] of prev) {
    if (!next.has(file)) changed.push(`reverted/cleaned ${showPath(file)}`);
  }
  return changed;
}

/**
 * Minimal persona-free protocol envelope (~15 lines).
 * Bypassed completely when `raw` is true (e.g., upper frameworks like HOPF).
 */
export function wrapPrompt({
  prompt,
  cwd,
  branch,
  readonly,
  preExistingPorcelain,
  isContinuation = false,
  raw = false,
}) {
  if (raw) return prompt;
  if (isContinuation) {
    const modeNote = readonly
      ? '[cospan follow-up | mode: readonly — do not create, edit, or delete files]'
      : '[cospan follow-up | mode: writable — ' +
        'never run git commit/push/reset/checkout unless explicitly asked]';
    return `${modeNote}\n\n${prompt}`;
  }

  const lines = [
    '[cospan delegation context]',
    `- Workspace: ${cwd} (git branch: ${branch}, date: ${new Date().toISOString().slice(0, 10)})`,
    readonly
      ? '- Access mode: READ-ONLY. Inspect and analyze freely; ' +
        'do NOT create, edit, or delete any files.'
      : '- Access mode: WRITABLE. You may edit workspace files needed for the task.',
    '- Safety guardrails (default-closed unless the task explicitly asks): ' +
      'never run `git commit`, `git push`, `git reset`, `git clean`, branch switches, ' +
      'package publishes, or destructive system commands.',
    '- Begin your final response with `Status: DONE`, `Status: DONE_WITH_CONCERNS`, ' +
      'or `Status: BLOCKED` followed by a concise, concrete report.',
  ];
  const dirtyBlock = !readonly ? formatDirtyContext(preExistingPorcelain) : '';
  if (dirtyBlock) lines.push(`- ${dirtyBlock}`);

  return `${lines.join('\n')}\n\n[Task]\n${prompt}`;
}
