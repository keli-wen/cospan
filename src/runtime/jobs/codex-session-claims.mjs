import { verifyCodexHome } from '../targets/codex-home.mjs';
import {
  changeCodexLedger,
  fitsLedger,
  promotedCodexClaim,
  readCodexLedger,
} from './codex-session-ledger.mjs';
import { pidAlive } from './store.mjs';

export function hasActiveClaims(entry, now) {
  return Object.values(entry.claims || {}).some(
    (claim) => claim.kind === 'promoted' || claim.expires_at > now
  );
}

export function assertResumable(entry) {
  switch (entry?.status) {
    case 'deleted':
      throw new Error('Codex session expired: Cospan pruned it');
    case 'deleting':
    case 'uncertain':
      throw new Error(`Codex session deletion is ${entry.status}; retry after reconciliation`);
    case undefined:
      throw new Error('managed Codex session is no longer in the ownership ledger');
  }
}

function findSourceKey(ledger, source, trajectory) {
  if (source.codex_session_key) return source.codex_session_key;
  return Object.keys(ledger.entries).find((key) =>
    ledger.entries[key].aliases?.some(
      (alias) => alias.job_id === source.id && alias.trajectory_dir === trajectory
    )
  );
}

export function reserveCodexSession(source, trajectory, jobId) {
  let snapshot;
  try {
    snapshot = readCodexLedger();
  } catch (error) {
    if (source.codex_session_key) throw error;
    return null;
  }
  const key = findSourceKey(snapshot, source, trajectory);
  if (!key) return null;
  const current = snapshot.entries[key];
  assertResumable(current);
  const home = verifyCodexHome(current.home);
  if (current.thread_id !== source.conversation_id?.toLowerCase()) {
    throw new Error('managed Codex job session does not match the ownership ledger');
  }
  if (current.status === 'untracked') return { home, key };
  changeCodexLedger((ledger, now) => {
    const entry = ledger.entries[key];
    assertResumable(entry);
    if (entry.status === 'untracked') return;
    for (const [id, claim] of Object.entries(entry.claims)) {
      if (claim.kind === 'reserved' && claim.expires_at <= now) delete entry.claims[id];
    }
    entry.claims[jobId] = { kind: 'reserved', expires_at: now + 60_000 };
    return true;
  });
  return { home, key };
}

function promote(entry, jobId, now) {
  const claim = entry.claims[jobId];
  if (!claim || claim.kind !== 'reserved' || claim.expires_at <= now) {
    throw new Error('managed Codex session reservation expired; retry continue');
  }
  entry.claims[jobId] = promotedCodexClaim();
}

export function promoteCodexClaim(key, alias) {
  return changeCodexLedger((ledger, now) => {
    const entry = ledger.entries[key];
    assertResumable(entry);
    if (entry.status !== 'untracked') promote(entry, alias.job_id, now);
    entry.last_activity_at = now;
    entry.aliases.push(alias);
    const aliasStored = fitsLedger(ledger);
    if (!aliasStored) entry.aliases.pop();
    return { aliasStored };
  });
}

export function findStaleCodexClaims(snapshot) {
  const stale = [];
  const alive = new Map();
  for (const [key, entry] of Object.entries(snapshot.entries)) {
    for (const [jobId, claim] of Object.entries(entry.claims || {})) {
      if (claim.kind !== 'promoted') continue;
      if (!alive.has(claim.pid)) alive.set(claim.pid, pidAlive(claim.pid));
      if (!alive.get(claim.pid)) stale.push({ key, jobId, claim });
    }
  }
  return stale;
}

export function clearStaleCodexClaims(ledger, stale) {
  let changed;
  for (const { key, jobId, claim } of stale) {
    const claims = ledger.entries[key]?.claims;
    const current = claims?.[jobId];
    if (
      current?.kind === 'promoted' &&
      current.pid === claim.pid &&
      current.token === claim.token
    ) {
      delete claims[jobId];
      changed = true;
    }
  }
  return changed;
}

export function recoverStaleCodexClaims(snapshot) {
  const stale = findStaleCodexClaims(snapshot);
  if (!stale.length) return false;
  return changeCodexLedger((ledger) => clearStaleCodexClaims(ledger, stale));
}

export function releaseCodexClaim(key, jobId, { reservationOnly = false } = {}) {
  if (!key) return;
  changeCodexLedger((ledger, now) => {
    const entry = ledger.entries[key];
    const claim = entry?.claims?.[jobId];
    if (!claim || (reservationOnly && claim.kind !== 'reserved')) return;
    if (claim.kind === 'promoted' && claim.pid !== process.pid) return;
    delete entry.claims[jobId];
    if (claim.kind === 'promoted') entry.last_activity_at = now;
    return true;
  });
}
