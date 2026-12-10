import { DAY_MS, isGcManaged } from './codex-session-ledger.mjs';
import { hasActiveClaims } from './codex-session-claims.mjs';

const MINUTE_MS = 60_000;

export function planCodexHome(entries, policy, { now = Date.now(), retryFailed = false } = {}) {
  const live = entries
    .filter(([, entry]) => isGcManaged(entry))
    .sort(
      ([, a], [, b]) =>
        a.last_activity_at - b.last_activity_at || a.thread_id.localeCompare(b.thread_id)
    );
  const excess = policy.maxSessions === null ? 0 : Math.max(0, live.length - policy.maxSessions);
  const pastLimit = new Set(
    live
      .filter(
        ([, entry], i) =>
          i < excess ||
          (policy.maxIdleDays !== null &&
            now - entry.last_activity_at >= policy.maxIdleDays * DAY_MS)
      )
      .map(([key]) => key)
  );
  return entries.map(([key, entry]) => ({
    key,
    entry,
    reason: skipReason(entry, pastLimit.has(key), policy, now, retryFailed),
  }));
}

function skipReason(entry, pastLimit, policy, now, retryFailed) {
  if (!isGcManaged(entry) || entry.status === 'deleting') return entry.status;
  if (hasActiveClaims(entry, now)) return 'active_claim';
  if (!pastLimit) return 'within_limits';
  if (now - entry.last_activity_at < policy.minIdleMinutes * MINUTE_MS) return 'min_idle';
  if (entry.deferred_until > now) return 'deferred';
  if (
    entry.next_retry_at > now &&
    !(retryFailed && ['failed', 'uncertain'].includes(entry.status))
  ) {
    return 'backoff';
  }
  return null;
}

export function failureDelay(attempts) {
  return Math.min(5 * MINUTE_MS * 2 ** Math.min(9, attempts - 1), DAY_MS);
}
