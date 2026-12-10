import { randomUUID } from 'node:crypto';
import { pidAlive } from './store.mjs';
import { changeCodexLedger, readCodexLedger, settleCodexEntry } from './codex-session-ledger.mjs';
import { failureDelay, planCodexHome } from './codex-session-policy.mjs';

const LEASE_MS = 60_000;
const DEFER_MS = 3_600_000;

export function entriesForHome(ledger, homeKey) {
  return Object.entries(ledger.entries).filter(([, entry]) => entry.home.key === homeKey);
}

export function isCodexLeaseActive(lease, now) {
  return Boolean(lease && (lease.expires_at > now || pidAlive(lease.pid)));
}

export function recoverCodexFences(ledger, homeKey, token) {
  for (const [, entry] of entriesForHome(ledger, homeKey)) {
    if (entry.status !== 'deleting' || entry.delete_fence.token !== token) continue;
    entry.status = entry.delete_fence.may_have_been_sent
      ? 'uncertain'
      : entry.delete_fence.previous;
    if (entry.status === 'uncertain') entry.last_outcome = 'uncertain';
    else delete entry.delete_fence;
  }
}

export function acquireCodexLease(homeKey) {
  const observed = readCodexLedger().leases[homeKey];
  if (isCodexLeaseActive(observed, Date.now())) return null;
  return (
    changeCodexLedger((ledger, now) => {
      const current = ledger.leases[homeKey];
      if (current && (current.token !== observed?.token || current.expires_at > now)) return;
      if (current) recoverCodexFences(ledger, homeKey, current.token);
      const token = randomUUID();
      ledger.leases[homeKey] = { token, pid: process.pid, expires_at: now + LEASE_MS };
      return token;
    }) ?? null
  );
}

export function renewCodexLease(homeKey, token) {
  return changeCodexLedger((ledger, now) => {
    const lease = ledger.leases[homeKey];
    if (lease?.token !== token) return;
    lease.expires_at = now + LEASE_MS;
    return true;
  });
}

export function releaseCodexLease(homeKey, token) {
  changeCodexLedger((ledger) => {
    if (ledger.leases[homeKey]?.token !== token) return;
    // Leave an unresolved fence for crash recovery if recording an outcome failed.
    if (entriesForHome(ledger, homeKey).some(([, entry]) => entry.status === 'deleting')) return;
    delete ledger.leases[homeKey];
    return true;
  });
}

export function fenceCodexDeletion(homeKey, key, token, policy, options) {
  return changeCodexLedger((ledger, now) => {
    const lease = ledger.leases[homeKey];
    if (lease?.token !== token || lease.expires_at <= now) {
      throw new Error('Codex session GC lost its lease');
    }
    const candidate = planCodexHome(entriesForHome(ledger, homeKey), policy, {
      ...options,
      now,
    }).find((row) => row.key === key);
    if (!candidate || candidate.reason) return;
    const { entry } = candidate;
    entry.delete_fence = { token, previous: entry.status, may_have_been_sent: true };
    entry.status = 'deleting';
    return true;
  });
}

function applyDeletionOutcome(entry, result, now) {
  const prior = entry.status === 'deleting' ? entry.delete_fence.previous : entry.status;
  const { outcome, error } = result;
  entry.last_outcome = outcome;
  if (error) entry.last_error = error.slice(0, 400);
  else delete entry.last_error;
  entry.status = prior;
  if (outcome === 'in_use' || outcome === 'blocked_by_reference') {
    entry.deferred_until = now + DEFER_MS;
  } else if (outcome !== 'unsupported') {
    entry.attempts = Math.min(entry.attempts + 1, Number.MAX_SAFE_INTEGER);
    entry.next_retry_at = now + failureDelay(entry.attempts);
    // Only a proven pre-send failure can release a fresh fence after a failed attempt.
    entry.status = outcome === 'failed' && prior !== 'uncertain' ? 'failed' : 'uncertain';
  }
  if (entry.status !== 'uncertain') delete entry.delete_fence;
}

export function recordCodexStartupFailure(homeKey, key, token, policy, options, result) {
  changeCodexLedger((ledger, now) => {
    if (ledger.leases[homeKey]?.token !== token) return;
    const candidate = planCodexHome(entriesForHome(ledger, homeKey), policy, {
      ...options,
      now,
    }).find((row) => row.key === key);
    if (!candidate || candidate.reason) return;
    applyDeletionOutcome(candidate.entry, result, now);
    return true;
  });
}

export function commitCodexDeletion(homeKey, key, token, result) {
  const committed = changeCodexLedger((ledger, now) => {
    const entry = ledger.entries[key];
    if (ledger.leases[homeKey]?.token !== token || entry?.delete_fence?.token !== token) return;
    if (entry.status !== 'deleting') return;
    if (result.outcome === 'deleted' || result.outcome === 'already_deleted') {
      ledger.entries[key] = settleCodexEntry(entry, result.outcome, now);
    } else {
      applyDeletionOutcome(entry, result, now);
    }
    return true;
  });
  if (!committed) throw new Error('could not settle Codex deletion: fencing token changed');
}
