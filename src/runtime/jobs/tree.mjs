import fs from 'node:fs';
import {
  completeJobRecord,
  liveJobStatus,
  loadState,
  loadTrajectoryJobs,
  PID_REUSED_ERROR,
  recordedJobStatus,
  repoRoot,
  sameWorker,
  updateState,
  workerIdentitySnapshot,
  workerPidReused,
} from './store.mjs';
import { compareProcessIdentity, processIdentity } from './process-tree.mjs';
import { resolveFamilyTrajectories } from './repo-family.mjs';
import { DEFAULT_CANCEL_GRACE_MS } from './worker-shared.mjs';

export function requestSafeJobCancellation(
  id,
  root,
  { getProcessIdentity = processIdentity } = {}
) {
  const preJob = (loadState(root).jobs || []).find((j) => j.id === id) || null;
  const reused =
    preJob &&
    recordedJobStatus(preJob) === 'running' &&
    workerPidReused(preJob, getProcessIdentity);
  return updateState((state) => {
    const targetJob = state.jobs?.find((j) => j.id === id);
    if (!targetJob) {
      return {
        ok: false,
        notFound: true,
        status: null,
        error: `no job "${id}" in this repository`,
      };
    }
    const status = recordedJobStatus(targetJob);
    // The unrelated process may have exited while we waited for the lock.
    // A published terminal report still takes precedence over our inspection.
    if (reused && (status === 'running' || status === 'crashed')) {
      if (!sameWorker(targetJob, preJob)) {
        return { ok: false, status, error: 'worker changed during cancellation; retry' };
      }
      completeJobRecord(state, targetJob, PID_REUSED_ERROR);
      // changed means a cancellation was requested and permits signaling the worker.
      return { ok: true, changed: false, job: targetJob, status: targetJob.status };
    }
    if (status !== 'running') {
      return { ok: true, changed: false, job: targetJob, status };
    }
    if (targetJob.worker_identity && targetJob.worker_identity.pid !== targetJob.pid) {
      return { ok: false, status, error: 'worker identity has an inconsistent PID' };
    }
    if (!targetJob.spec_file) {
      return { ok: false, status, error: 'job has no spec_file cancellation channel' };
    }
    targetJob.cancel_requested_at ||= new Date().toISOString();
    fs.writeFileSync(targetJob.spec_file + '.cancel', targetJob.cancel_requested_at);
    return { ok: true, changed: true, job: targetJob, status };
  }, root);
}

export function terminateVerifiedWorker(job, { getProcessIdentity = processIdentity } = {}) {
  // Worker registers SIGTERM handlers right before publishing worker_started_at;
  // gating on it avoids killing a booting worker before it can write a canceled report.
  if (!job.worker_started_at) return;
  if (!job.worker_identity || process.platform === 'win32') return;
  const current = getProcessIdentity(job.pid, { expectedBorn: job.worker_identity.born });
  if (compareProcessIdentity(current, job.worker_identity) === 'match') {
    try {
      process.kill(current.pid, 'SIGTERM');
    } catch {}
  }
}

function collectFamilyJobEntries(root, { strict = false } = {}) {
  const byId = new Map();
  const readErrors = [];
  for (const entry of resolveFamilyTrajectories(root)) {
    const wsRoot = entry.workspace_root;
    let jobs;
    try {
      jobs = loadTrajectoryJobs(entry.trajectory_dir, { strict });
    } catch (err) {
      readErrors.push({
        id: wsRoot,
        error: `unreadable trajectory state (${err?.message || err})`,
      });
      continue;
    }
    for (const job of jobs) {
      if (job?.id && !byId.has(job.id)) byId.set(job.id, { job, wsRoot });
    }
  }
  return { entries: [...byId.values()], readErrors };
}

function scanTransitiveDescendants(rootId, root, { strict = false } = {}) {
  if (!rootId) return { descendants: [], readErrors: [] };
  const { entries, readErrors } = collectFamilyJobEntries(root, { strict });
  const visited = new Set([rootId]);
  for (let changed = true; changed;) {
    changed = false;
    for (const { job } of entries) {
      if (visited.has(job.id)) continue;
      if (visited.has(job.parent_job_id) || visited.has(job.flow_id)) {
        visited.add(job.id);
        changed = true;
      }
    }
  }
  visited.delete(rootId);
  return { descendants: entries.filter(({ job }) => visited.has(job.id)), readErrors };
}

export function collectTransitiveDescendants(rootId, root = repoRoot()) {
  return scanTransitiveDescendants(rootId, root).descendants;
}

export function listRunningDescendants(rootId, root = repoRoot(), { strict = false } = {}) {
  const { descendants, readErrors } = scanTransitiveDescendants(rootId, root, { strict });
  const running = descendants.filter(({ job }) => liveJobStatus(job) === 'running');
  return { running, readErrors };
}

export function hasRunningDescendants(parentOrFlowId, root = repoRoot()) {
  return listRunningDescendants(parentOrFlowId, root).running.length > 0;
}

export function cancelFlowDescendants(parentOrFlowId, root = repoRoot(), opts) {
  if (!parentOrFlowId) return { canceled: [], failed: [] };
  // Include stale records so the cancellation path can reconcile them under their own lock.
  const { descendants, readErrors } = scanTransitiveDescendants(parentOrFlowId, root, {
    strict: true,
  });
  const getProcessIdentity = opts?.getProcessIdentity ?? workerIdentitySnapshot();
  const canceled = [];
  const failed = [...readErrors];
  for (const { job, wsRoot } of descendants) {
    if (recordedJobStatus(job) !== 'running') continue;
    try {
      const res = requestSafeJobCancellation(job.id, wsRoot, { getProcessIdentity });
      if (!res.ok) {
        failed.push({ id: job.id, error: res.error || 'Unable to cancel descendant job.' });
      } else if (res.changed) {
        terminateVerifiedWorker(res.job);
        canceled.push(job.id);
      }
    } catch (err) {
      failed.push({ id: job.id, error: err?.message || 'Failed to request cancellation.' });
    }
  }
  return { canceled, failed };
}

export async function settleFlowDescendants(
  parentOrFlowId,
  root = repoRoot(),
  graceMs = DEFAULT_CANCEL_GRACE_MS,
  opts
) {
  const canceledIds = new Set();
  const failedMap = new Map();
  const scan = () => {
    const res = cancelFlowDescendants(parentOrFlowId, root, opts);
    for (const cid of res.canceled) canceledIds.add(cid);
    for (const err of res.failed) failedMap.set(err.id, err.error);
  };
  const deadline = Date.now() + Math.max(0, graceMs);
  scan();
  if (!canceledIds.size && !failedMap.size) {
    return { ok: true, canceled: [], remaining: [], failed: [] };
  }
  while (Date.now() < deadline && hasRunningDescendants(parentOrFlowId, root)) {
    await new Promise((r) => setTimeout(r, 80));
    scan();
  }
  const finalScan = listRunningDescendants(parentOrFlowId, root, { strict: true });
  for (const err of finalScan.readErrors) failedMap.set(err.id, err.error);
  const remaining = finalScan.running.map(({ job }) => job.id);
  const failed = [...failedMap.entries()].map(([id, error]) => ({ id, error }));
  return {
    ok: remaining.length === 0 && failed.length === 0,
    canceled: [...canceledIds],
    remaining,
    failed,
  };
}

export function cancelJobTree(id, root, opts) {
  const res = requestSafeJobCancellation(id, root, opts);
  if (!res.ok) return res;
  const { canceled: descendants, failed: descendantErrors } = cancelFlowDescendants(id, root, opts);
  if (res.changed) terminateVerifiedWorker(res.job);
  if (descendantErrors.length > 0) {
    const detail = descendantErrors.map((e) => `${e.id}: ${e.error}`).join('; ');
    return {
      ...res,
      ok: false,
      descendants,
      descendantErrors,
      error: `Failed to cancel descendant job(s): ${detail}`,
    };
  }
  return { ...res, descendants, descendantErrors: [] };
}
