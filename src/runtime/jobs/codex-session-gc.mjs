import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  openCodexAppServer,
  RPC_SHUTDOWN_MS,
  RPC_TIMEOUT_MS,
  terminateProcessTree,
} from '../drivers/codex-app-server.mjs';
import { deleteCodexSession, probeCodexSessionDeletion } from '../drivers/codex-session-delete.mjs';
import { buildSpawnCommand, resolveTargetBinary } from '../targets/registry.mjs';
import { resolveCospanBinPath } from '../targets/package-bin.mjs';
import { loadEffectiveConfig } from '../targets/config.mjs';
import { verifyCodexStorage } from '../targets/codex-home.mjs';
import { changeCodexLedger, isGcManaged, readCodexLedger } from './codex-session-ledger.mjs';
import {
  clearStaleCodexClaims,
  findStaleCodexClaims,
  recoverStaleCodexClaims,
} from './codex-session-claims.mjs';
import { planCodexHome } from './codex-session-policy.mjs';
import { processTable, stopExecution } from './process-tree.mjs';
import {
  acquireCodexLease,
  commitCodexDeletion,
  entriesForHome,
  fenceCodexDeletion,
  isCodexLeaseActive,
  recordCodexStartupFailure,
  recoverCodexFences,
  releaseCodexLease,
  renewCodexLease,
} from './codex-session-leases.mjs';

const AUTO_THROTTLE_MS = 15 * 60_000;
const AUTO_PASS_MS = 60_000;
const AUTO_DELETES = 25;
const HEARTBEAT_MS = 15_000;
const homeKey = ([, entry]) => entry.home.key;

function groupHomes(ledger) {
  const groups = new Map();
  for (const row of Object.entries(ledger.entries)) {
    const key = homeKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

export function previewCodexSessions(policy, options) {
  const ledger = readCodexLedger();
  const now = options?.now ?? Date.now();
  clearStaleCodexClaims(ledger, findStaleCodexClaims(ledger));
  const sessions = [];
  for (const [key, rows] of groupHomes(ledger)) {
    const lease = ledger.leases[key];
    const busy = isCodexLeaseActive(lease, now);
    if (lease && !busy) recoverCodexFences(ledger, key, lease.token);
    const plan = planCodexHome(rows, policy, { ...options, now });
    const eligible = plan.find(({ reason }) => !reason);
    const homeSkip = eligible ? previewHomeSkip(busy, eligible.entry.home) : null;
    for (const { entry, reason } of plan) {
      const skip = reason || homeSkip;
      sessions.push({
        home: entry.home.path,
        thread_id: entry.thread_id,
        alias_count: entry.aliases?.length || 0,
        status: entry.status,
        eligible: !skip,
        skip_reason: skip,
        last_activity_at: entry.last_activity_at ?? null,
        last_outcome: entry.last_outcome ?? null,
        next_retry_at: entry.next_retry_at ?? null,
        deferred_until: entry.deferred_until ?? null,
      });
    }
  }
  return sessions;
}

function previewHomeSkip(busy, home) {
  return busy ? 'home_busy' : homeValidationError(home);
}

function homeValidationError(home) {
  try {
    verifyCodexStorage(home);
    return null;
  } catch (error) {
    return error.message;
  }
}

function planPrune(rows, policy, options) {
  return planCodexHome(rows, policy, options).sort(
    (a, b) =>
      (a.entry.last_activity_at ?? 0) - (b.entry.last_activity_at ?? 0) ||
      a.entry.thread_id.localeCompare(b.entry.thread_id)
  );
}

function record(report, entry, result) {
  report.outcomes.push({ home: entry.home.path, thread_id: entry.thread_id, ...result });
  if (['failed', 'uncertain', 'unsupported'].includes(result.outcome)) report.ok = false;
}

function remainingBudget(deadline) {
  return Math.min(RPC_TIMEOUT_MS, deadline - Date.now() - RPC_SHUTDOWN_MS);
}

async function deleteCandidates({ key, token, policy, options, report, pass, candidates, rpc }) {
  for (const candidate of candidates) {
    const budget = remainingBudget(pass.deadline);
    if (budget <= 0 || pass.attempts >= pass.limit) break;
    const { entry } = candidate;
    if (!fenceCodexDeletion(key, candidate.key, token, policy, options)) {
      record(report, entry, { outcome: 'protected', reason: 'eligibility_changed' });
      continue;
    }
    pass.attempts++;
    const problem = homeValidationError(entry.home);
    const result = problem
      ? { outcome: 'failed', error: problem }
      : await deleteCodexSession(rpc, entry.thread_id, {
          budget: Math.max(1, remainingBudget(pass.deadline)),
        });
    commitCodexDeletion(key, candidate.key, token, result);
    record(report, entry, result);
    if (problem || result.outcome === 'unsupported' || result.outcome === 'uncertain') break;
  }
}

async function terminateCodexAppServer(child) {
  try {
    if (child.exitCode == null && child.signalCode == null) {
      let rows = processTable();
      const root = rows?.find((row) => row.pid === child.pid);
      await stopExecution(root, [], () => {
        const first = rows;
        rows = null;
        return first || processTable();
      });
    }
  } finally {
    terminateProcessTree(child);
  }
}

async function pruneHome(key, rows, policy, options, report, pass, binary) {
  const planned = planPrune(rows, policy, options);
  const mightRecover = planned.some(({ entry }) => entry.status === 'deleting');
  const home = rows.find(([, entry]) => isGcManaged(entry))?.[1].home;
  if (!home || (!mightRecover && planned.every(({ reason }) => reason))) return;
  const token = acquireCodexLease(key);
  if (!token) {
    report.skipped_homes.push({ home: home.path, reason: 'home_busy' });
    return;
  }
  let rpc;
  let firstCandidate;
  let heartbeatError;
  const heartbeat = setInterval(() => {
    try {
      if (!renewCodexLease(key, token)) throw new Error('Codex session GC lost its lease');
    } catch (error) {
      heartbeatError ||= error;
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();
  try {
    const current = entriesForHome(readCodexLedger(), key);
    const candidates = planPrune(current, policy, options).filter(({ reason }) => !reason);
    firstCandidate = candidates[0];
    const budget = remainingBudget(pass.deadline);
    if (!firstCandidate || budget <= 0) return;
    rpc = await openCodexAppServer(binary, home, {
      timeoutMs: budget,
      terminate: terminateCodexAppServer,
    });
    if (heartbeatError) throw heartbeatError;
    await deleteCandidates({ key, token, policy, options, report, pass, candidates, rpc });
  } catch (error) {
    if (firstCandidate && !rpc) {
      const result = { outcome: 'failed', error: error.message };
      recordCodexStartupFailure(key, firstCandidate.key, token, policy, options, result);
      record(report, firstCandidate.entry, result);
    } else {
      report.ok = false;
      report.errors.push({ home: home.path, error: error.message });
    }
  } finally {
    try {
      await rpc?.close();
    } catch (error) {
      report.ok = false;
      report.errors.push({ home: home.path, error: error.message });
    } finally {
      clearInterval(heartbeat);
      releaseCodexLease(key, token);
    }
  }
}

export async function pruneCodexSessions(policy, { auto = false, retryFailed = false } = {}) {
  const deadline = auto ? Date.now() + AUTO_PASS_MS : Infinity;
  const pass = { deadline, limit: auto ? AUTO_DELETES : Infinity, attempts: 0 };
  let ledger = readCodexLedger();
  const report = { ok: true, outcomes: [], skipped_homes: [], errors: [] };
  const options = { retryFailed };
  const binary = resolveTargetBinary('codex');
  const capability = probeCodexSessionDeletion(binary);
  if (!capability.ok) {
    return { ...report, ok: false, capability: 'unsupported', errors: [capability] };
  }
  report.capability = 'supported';
  if (recoverStaleCodexClaims(ledger)) ledger = readCodexLedger();
  for (const [key, rows] of groupHomes(ledger)) {
    if (pass.attempts >= pass.limit || remainingBudget(deadline) <= 0) break;
    await pruneHome(key, rows, policy, options, report, pass, binary);
  }
  return report;
}

function autoDisabled(env) {
  if (env.COSPAN_DISABLE_AUTO_GC === '1') return true;
  return (env.NODE_ENV === 'test' || env.COSPAN_TEST === '1') && env.COSPAN_TEST_AUTO_GC !== '1';
}

export async function runAutomaticCodexGc() {
  if (autoDisabled(process.env)) return null;
  const { retention } = loadEffectiveConfig({ globalOnly: true });
  if (!retention.trusted.enabled) return null;
  return pruneCodexSessions(retention.trusted, { auto: true });
}

export function scheduleCodexGc() {
  if (autoDisabled(process.env)) return;
  const { retention } = loadEffectiveConfig({ globalOnly: true });
  if (!retention.trusted.enabled) return;
  const snapshot = readCodexLedger();
  if (!Object.values(snapshot.entries).some(isGcManaged)) return;
  const scheduled = changeCodexLedger((ledger, now) => {
    if (now - (ledger.last_auto_at || 0) < AUTO_THROTTLE_MS) return;
    ledger.last_auto_at = now;
    return true;
  });
  if (!scheduled) return;
  const command = buildSpawnCommand(process.execPath, [
    path.resolve(resolveCospanBinPath()),
    '_sessions_gc',
  ]);
  const env = { ...process.env };
  for (const key of ['COSPAN_HOME', 'COSPAN_CONFIG_DIR', 'CODEX_BIN']) {
    if (env[key]) env[key] = path.resolve(env[key]);
  }
  const child = spawn(command.cmd, command.args, {
    cwd: os.tmpdir(),
    env,
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.on('error', () => {});
  child.unref();
}
