import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { cospanHomeDir, workspaceTrajectoryDir } from '../targets/config.mjs';
import { atomicJSON, readTextRetry, withStateLock } from './state-lock.mjs';

export const DAY_MS = 86_400_000;
export const LIVE_ROOT_CAP = 5000;
export const ALIAS_CAP = 20_000;
export const BYTE_CAP = 16 * 1024 * 1024;
export const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const SETTLED_CAP = 1000;
const RESUME_STATUSES = ['tracked', 'deleting', 'uncertain', 'failed', 'untracked'];
const ALIAS_FIELDS = [
  'cwd',
  'started_at',
  'timeout',
  'model',
  'effort',
  'model_inherit',
  'effort_inherit',
  'permissions',
  'readonly',
  'raw',
];
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value) => typeof value === 'string' && value.length > 0;
const time = (value) => Number.isSafeInteger(value) && value >= 0;
const safePid = (value) => Number.isSafeInteger(value) && value > 0;

export function sessionKey(home, id) {
  return `${home.key}::${id.toLowerCase()}`;
}

export function isGcManaged(entry) {
  return entry.status !== 'deleted' && entry.status !== 'untracked';
}

export function ledgerPath() {
  return path.join(cospanHomeDir(), 'native-sessions', 'codex.json');
}

function validHome(home) {
  return (
    object(home) &&
    nonempty(home.key) &&
    path.isAbsolute(home.path || '') &&
    typeof home.identity === 'string' &&
    /^\d+:\d+:-?\d+$/u.test(home.identity)
  );
}

function validClaim(claim) {
  return (
    object(claim) &&
    (claim.kind === 'reserved'
      ? time(claim.expires_at)
      : claim.kind === 'promoted' && safePid(claim.pid) && UUID.test(claim.token))
  );
}

export function promotedCodexClaim(pid = process.pid) {
  return { kind: 'promoted', pid, token: randomUUID() };
}

function validAlias(alias) {
  return (
    object(alias) &&
    nonempty(alias.job_id) &&
    nonempty(alias.started_at) &&
    path.isAbsolute(alias.trajectory_dir || '') &&
    path.isAbsolute(alias.workspace_root || '') &&
    path.isAbsolute(alias.cwd || '')
  );
}

function validFence(entry) {
  if (!['deleting', 'uncertain'].includes(entry.status)) return !entry.delete_fence;
  const fence = entry.delete_fence;
  return (
    object(fence) &&
    nonempty(fence.token) &&
    typeof fence.may_have_been_sent === 'boolean' &&
    (entry.status !== 'uncertain' || fence.may_have_been_sent) &&
    ['tracked', 'failed', 'uncertain'].includes(fence.previous)
  );
}

function validEntry(key, entry) {
  if (!object(entry) || !validHome(entry.home) || !UUID.test(entry.thread_id)) return false;
  if (sessionKey(entry.home, entry.thread_id) !== key) return false;
  if (entry.status === 'deleted') {
    return (
      time(entry.settled_at) &&
      Array.isArray(entry.alias_refs) &&
      entry.alias_refs.every((ref) => typeof ref === 'string' && /^[a-f0-9]{32}$/u.test(ref))
    );
  }
  return (
    RESUME_STATUSES.includes(entry.status) &&
    time(entry.last_activity_at) &&
    time(entry.created_at) &&
    time(entry.attempts) &&
    validFence(entry) &&
    [entry.next_retry_at, entry.deferred_until].every((value) => value == null || time(value)) &&
    Array.isArray(entry.aliases) &&
    entry.aliases.every(validAlias) &&
    object(entry.claims) &&
    Object.values(entry.claims).every(validClaim)
  );
}

function validLedger(ledger) {
  return (
    object(ledger) &&
    ledger.schemaVersion === 1 &&
    object(ledger.entries) &&
    Object.entries(ledger.entries).every(([k, e]) => validEntry(k, e)) &&
    object(ledger.leases) &&
    Object.values(ledger.leases).every(
      (lease) =>
        object(lease) && nonempty(lease.token) && safePid(lease.pid) && time(lease.expires_at)
    ) &&
    (ledger.last_auto_at == null || time(ledger.last_auto_at)) &&
    Object.values(ledger.entries).every(
      (entry) =>
        entry.status !== 'deleting' ||
        ledger.leases[entry.home.key]?.token === entry.delete_fence.token
    )
  );
}

export function readCodexLedger() {
  const file = ledgerPath();
  try {
    if (fs.statSync(file).size > BYTE_CAP) throw new Error('oversized');
    const raw = readTextRetry(file);
    if (Buffer.byteLength(raw) > BYTE_CAP) throw new Error('oversized');
    const ledger = JSON.parse(raw);
    if (!validLedger(ledger)) throw new Error('invalid schema');
    return ledger;
  } catch (error) {
    if (error.code === 'ENOENT') return { schemaVersion: 1, entries: {}, leases: {} };
    throw new Error(`Codex session ledger is unreadable, corrupt, or unsupported: ${file}`, {
      cause: error,
    });
  }
}

function pruneSettled(ledger, now) {
  const settled = Object.entries(ledger.entries)
    .filter(([, entry]) => entry.status === 'deleted')
    .sort(([, a], [, b]) => b.settled_at - a.settled_at);
  for (const [i, [key, entry]] of settled.entries()) {
    if (i >= SETTLED_CAP || now - entry.settled_at >= 7 * DAY_MS) delete ledger.entries[key];
  }
}

export function changeCodexLedger(change) {
  const file = ledgerPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withStateLock(path.join(path.dirname(file), 'codex.lock'), () => {
    const ledger = readCodexLedger();
    const now = Date.now();
    pruneSettled(ledger, now);
    const result = change(ledger, now);
    if (result !== undefined) {
      pruneSettled(ledger, now);
      const bytes = Buffer.byteLength(JSON.stringify(ledger)) + 1;
      if (bytes > BYTE_CAP) throw new Error('Codex session ledger has reached its storage limit');
      atomicJSON(file, ledger);
    }
    return result;
  });
}

export function makeResumeAlias(job, root) {
  const alias = {
    job_id: job.id,
    trajectory_dir: path.resolve(workspaceTrajectoryDir(root)),
    workspace_root: root,
  };
  for (const key of ALIAS_FIELDS) {
    if (job[key] !== undefined) alias[key] = job[key];
  }
  return alias;
}

export function aliasRef(jobId, trajectory) {
  return createHash('sha256')
    .update(jobId)
    .update('\0')
    .update(trajectory)
    .digest('hex')
    .slice(0, 32);
}

export function settleCodexEntry(entry, lastOutcome, now) {
  return {
    status: 'deleted',
    home: entry.home,
    thread_id: entry.thread_id,
    settled_at: now,
    last_outcome: lastOutcome,
    alias_refs: entry.aliases.map((alias) => aliasRef(alias.job_id, alias.trajectory_dir)),
  };
}

export function fitsLedger(ledger) {
  const resumable = Object.values(ledger.entries).filter((entry) => entry.status !== 'deleted');
  const aliases = resumable.reduce((count, entry) => count + entry.aliases.length, 0);
  // Keep room for leases, fences, and outcome metadata after admission.
  const bytes = Buffer.byteLength(JSON.stringify(ledger)) + resumable.length * 640;
  return resumable.length <= LIVE_ROOT_CAP && aliases <= ALIAS_CAP && bytes <= BYTE_CAP;
}

export function admitCodexSession(home, threadId, alias, workerPid = process.pid) {
  if (!UUID.test(threadId)) return null;
  const key = sessionKey(home, threadId);
  return (
    changeCodexLedger((ledger, now) => {
      if (Object.hasOwn(ledger.entries, key)) return;
      ledger.entries[key] = {
        home,
        thread_id: threadId.toLowerCase(),
        created_at: now,
        last_activity_at: now,
        status: 'tracked',
        aliases: [alias],
        claims: { [alias.job_id]: promotedCodexClaim(workerPid) },
        attempts: 0,
      };
      if (fitsLedger(ledger)) return key;
    }) ?? null
  );
}

export function untrackCodexSession(id) {
  return changeCodexLedger((ledger) => {
    const byThread = UUID.test(id);
    const matches = Object.entries(ledger.entries).filter(([, entry]) =>
      byThread
        ? entry.thread_id === id.toLowerCase()
        : entry.aliases?.some((alias) => alias.job_id === id)
    );
    if (matches.length !== 1) {
      throw new Error(
        matches.length ? 'ambiguous session; use a Cospan job ID' : `no owned session: ${id}`
      );
    }
    const [, entry] = matches[0];
    if (entry.status === 'untracked') return;
    if (['deleted', 'deleting', 'uncertain'].includes(entry.status)) {
      throw new Error(`cannot untrack a ${entry.status} Codex session`);
    }
    entry.status = 'untracked';
    entry.claims = {};
    entry.last_outcome = 'untracked';
    delete entry.next_retry_at;
    delete entry.deferred_until;
    delete entry.last_error;
    return entry.thread_id;
  });
}
