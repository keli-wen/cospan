import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadJobRetentionLimit, workspaceTrajectoryDir } from '../targets/config.mjs';
import { compareProcessIdentity, processIdentity, processTable } from './process-tree.mjs';
import { sh } from './envelope.mjs';
import { registerRepoTrajectory, resolveFamilyTrajectories } from './repo-family.mjs';
import {
  atomicJSON,
  fileExistsRetry,
  readTextRetry,
  replaceFile,
  withStateLock,
} from './state-lock.mjs';
import { die, durationToMs } from './contract.mjs';

const TERMINAL_STATUSES = new Set(['done', 'canceled', 'error', 'attention']);
// The worker can wait 10s for its record, then inspect its identity and acquire state.lock.
export const STARTUP_GRACE_MS = 60_000;
// Allow startup-gate waits on the fallback path and multiple Windows process scans in teardown.
export const TEARDOWN_BUFFER_MS = 180_000;
const PROCESS_TABLE_STARTUP_GRACE_MS = 500;
const repoRootCache = new Map();

export function repoRoot(cwd = process.cwd()) {
  if (repoRootCache.has(cwd)) return repoRootCache.get(cwd);
  const r = sh('git', ['rev-parse', '--show-toplevel'], { cwd });
  const root = r.code === 0 && r.out ? path.normalize(r.out) : path.resolve(cwd);
  repoRootCache.set(cwd, root);
  return root;
}

/**
 * Out-of-workspace trajectory & state directory (`~/.cospan/trajectories/<slug>-<sha256_16>/`).
 * Keeps user repositories 100% clean while preserving state and raw delegation trajectories.
 */
export function workspaceStateDir(root = repoRoot()) {
  const dir = workspaceTrajectoryDir(root);
  fs.mkdirSync(path.join(dir, 'jobs'), { recursive: true });
  return dir;
}

function stateFilePath(root = repoRoot()) {
  return path.join(workspaceStateDir(root), 'state.json');
}

export function loadState(root = repoRoot()) {
  const file = stateFilePath(root);
  let raw;
  try {
    raw = readTextRetry(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return { jobs: [], sessions: {} };
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid cospan state file: ${file}`);
  }
  return parsed;
}

function probePid(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return 'exited';
  try {
    process.kill(pid, 0);
    return 'present';
  } catch (error) {
    return error.code === 'EPERM' ? 'denied' : 'exited';
  }
}

export function pidAlive(pid) {
  return probePid(pid) !== 'exited';
}

export function readFinalStatusMeta(job) {
  if (!job?.result_file) return null;
  try {
    return JSON.parse(readTextRetry(job.result_file + '.status.json'));
  } catch {
    return null;
  }
}

function indexProcesses() {
  const rows = processTable();
  return rows ? new Map(rows.map((row) => [row.pid, row])) : null;
}

// undefined means a successful lookup found no PID. null means absence is unverified.
function indexedIdentity(byPid, pid, startedAt, capturedAt) {
  if (!byPid || !Number.isFinite(startedAt) || startedAt >= capturedAt) return null;
  const identity = byPid.get(pid);
  // A newly created process may not be visible in the first Windows listing.
  return identity ?? (capturedAt - startedAt >= PROCESS_TABLE_STARTUP_GRACE_MS ? undefined : null);
}

// Each delete or descendant scan gets a fresh, lazy table. Linux looks up
// individual PIDs through procfs or legacy ps with the saved birth time.
export function workerIdentitySnapshot() {
  if (process.platform === 'linux') return processIdentity;
  let byPid;
  let capturedAt;
  return (pid, { startedAt }) => {
    if (!Number.isFinite(startedAt)) return null;
    if (byPid === undefined) {
      capturedAt = Date.now();
      byPid = indexProcesses();
    }
    return indexedIdentity(byPid, pid, startedAt, capturedAt);
  };
}

function workerStartMs(job) {
  const started = Date.parse(job.worker_started_at);
  return Number.isFinite(started) ? started : Date.parse(job.started_at);
}

let snapshot;
function polledIdentity(pid, options) {
  if (process.platform === 'linux') return processIdentity(pid, options);
  if (!Number.isFinite(options.startedAt)) return processIdentity(pid, options);
  const now = Date.now();
  if (!snapshot || now >= snapshot.expires || now < snapshot.at) {
    // A slow PowerShell query can itself take longer than the cache lifetime.
    const byPid = indexProcesses();
    snapshot = { at: now, expires: Date.now() + 2000, byPid };
  }
  return indexedIdentity(snapshot.byPid, pid, options.startedAt, snapshot.at);
}

function expectedWorkerIdentity(job) {
  const expected = job.worker_identity;
  return expected?.born && expected.born !== 'unknown' && expected.pid === job.pid
    ? expected
    : null;
}

export function workerPidReused(job, getIdentity) {
  return inspectWorker(job, getIdentity) === 'worker_pid_reused';
}

export function inspectWorker(job, getIdentity = polledIdentity, { checkIdentity = true } = {}) {
  const probe = probePid(job?.pid);
  if (probe === 'exited') return probe;
  const checkAbsence = process.platform === 'win32' && probe === 'denied';
  const expected = expectedWorkerIdentity(job);
  if (!checkAbsence && (!checkIdentity || !expected)) return null;
  const startedAt = workerStartMs(job);
  const current = getIdentity(job.pid, { expectedBorn: expected?.born, startedAt });
  if (
    checkAbsence &&
    current === undefined &&
    Date.now() - startedAt >= PROCESS_TABLE_STARTUP_GRACE_MS
  ) {
    return 'worker_pid_missing';
  }
  return current?.pid === job.pid && compareProcessIdentity(current, expected) === 'mismatch'
    ? 'worker_pid_reused'
    : null;
}

// Apply an inspection only to the same attempt. Recheck the signal probe under
// state.lock without launching another process-table command there.
export function recheckWorker(job, inspection) {
  if (inspection === 'worker_pid_reused') return inspection;
  const probe = probePid(job.pid);
  if (probe === 'exited') return inspection ?? probe;
  return probe === 'denied' && inspection === 'worker_pid_missing' ? inspection : null;
}

export function sameWorker(job, previous) {
  return (
    job.pid === previous?.pid &&
    job.started_at === previous?.started_at &&
    job.worker_started_at === previous?.worker_started_at &&
    job.worker_identity?.pid === previous?.worker_identity?.pid &&
    job.worker_identity?.born === previous?.worker_identity?.born
  );
}

function terminalJobOutcome(job) {
  if (TERMINAL_STATUSES.has(job.status)) return { status: job.status };
  const final = readFinalStatusMeta(job);
  return TERMINAL_STATUSES.has(final?.status) ? final : null;
}

function hasArtifactActivity(file, offset = 0) {
  if (!file) return false;
  try {
    return fs.statSync(file, { throwIfNoEntry: false })?.size > offset;
  } catch (error) {
    // A sharing violation or another read error does not establish an empty artifact.
    return error.code !== 'ENOTDIR';
  }
}

function workerError(reason, error, endMs) {
  return {
    status: 'error',
    reason,
    error,
    finished_at: new Date(endMs).toISOString(),
    worker_reconciled: true,
  };
}

function startupFailure(job, now) {
  const end = Date.parse(job.started_at) + STARTUP_GRACE_MS;
  if (
    now >= end &&
    job.worker_identity === null &&
    !job.worker_started_at &&
    !hasArtifactActivity(job.log_file, job.startup_log_offset) &&
    !hasArtifactActivity(job.progress_file) &&
    !hasArtifactActivity(job.events_file)
  ) {
    return workerError('worker_startup_failed', 'Worker did not publish startup or activity.', end);
  }
  return null;
}

function deadlineFailure(job, now) {
  const recorded = Date.parse(job.hard_deadline_at);
  const timeout = durationToMs(job.timeout);
  const deadline = Number.isFinite(recorded)
    ? recorded
    : timeout > 0
      ? Date.parse(job.started_at) + timeout
      : NaN;
  const end = deadline + TEARDOWN_BUFFER_MS;
  return now >= end
    ? workerError(
        'worker_deadline_exceeded',
        'Worker exceeded its deadline and teardown grace.',
        end
      )
    : null;
}

function lastKnownWorkerTime(job) {
  return (
    Date.parse(job.execution_started_at) ||
    Date.parse(job.worker_started_at) ||
    Date.parse(job.started_at) ||
    0
  );
}

function workerFailure(job, inspection) {
  const now = Date.now();
  if (inspection === 'worker_pid_reused') {
    return workerError(
      inspection,
      'Recorded worker PID belongs to another process.',
      lastKnownWorkerTime(job)
    );
  }
  const startup = startupFailure(job, now);
  if (startup) return startup;
  if (inspection === 'worker_pid_missing') {
    return workerError(
      inspection,
      'Recorded worker PID is absent from the Windows process table.',
      lastKnownWorkerTime(job)
    );
  }
  return deadlineFailure(job, now);
}

export function workerAlive(job, inspection) {
  return Boolean(job) && (inspection === undefined ? inspectWorker(job) : inspection) === null;
}

export function reconciledWorkerAlive(job, outcome = job) {
  return Boolean(job.worker_reconciled || outcome.worker_reconciled) && workerAlive(job);
}

export function cancellationJobOutcome(job, inspection) {
  const terminal = terminalJobOutcome(job);
  if (terminal && !job.worker_reconciled) return terminal;
  const evidence = inspection === undefined ? inspectWorker(job) : inspection;
  if (workerAlive(job, evidence)) {
    // A reconciled record from an earlier version may still own a live worker.
    return { status: 'running' };
  }
  const outcome = terminal ?? liveJobOutcome(job, evidence);
  return outcome.status === 'crashed'
    ? workerError(
        'worker_exited',
        'Worker exited without publishing a report.',
        lastKnownWorkerTime(job)
      )
    : outcome;
}

export function liveJobOutcome(job, inspection) {
  const terminal = terminalJobOutcome(job);
  if (terminal) return terminal;
  const evidence = inspection === undefined ? inspectWorker(job) : inspection;
  if (
    (evidence === 'exited' || evidence === 'worker_pid_missing') &&
    !job.spec_file &&
    fileExistsRetry(job.result_file)
  ) {
    return { status: 'done' };
  }
  const failure = workerFailure(job, evidence);
  if (failure) return failure;
  return { status: evidence === 'exited' ? 'crashed' : 'running' };
}

export function recordedJobStatus(job) {
  return liveJobOutcome(job).status;
}

export { recordedJobStatus as liveJobStatus };

export function refreshJobs(state) {
  for (const job of state.jobs || []) Object.assign(job, liveJobOutcome(job));
}

function unlinkFlowRosterArtifacts(old) {
  if (old.target !== 'flow' || !old.spec_file || !old.id) return;
  const jobsDir = path.dirname(old.spec_file);
  const prefix = `${old.id}-`;
  try {
    for (const name of fs.readdirSync(jobsDir)) {
      if (name.startsWith(prefix) && name.endsWith('.roster.json')) {
        try {
          fs.unlinkSync(path.join(jobsDir, name));
        } catch {}
      }
    }
  } catch {}
}

export function unlinkJobArtifacts(old) {
  const artifacts = [
    old.spec_file,
    old.spec_file ? `${old.spec_file}.cancel` : null,
    old.events_file,
    old.progress_file,
    old.result_file,
    old.result_file ? `${old.result_file}.status.json` : null,
    old.spec_file ? old.spec_file.replace(/\.spec\.json$/u, '.trace.json') : null,
    old.spec_file ? old.spec_file.replace(/\.spec\.json$/u, '.checkpoint.json') : null,
    old.log_file,
  ];
  for (const f of artifacts) {
    if (!f) continue;
    try {
      fs.unlinkSync(f);
    } catch {}
  }
  unlinkFlowRosterArtifacts(old);
}

function terminalCompletedMs(job) {
  const direct = Date.parse(job.finished_at || '');
  if (Number.isFinite(direct)) return direct;
  const final = readFinalStatusMeta(job);
  const fromStatus = Date.parse(final?.finished_at || '');
  if (Number.isFinite(fromStatus)) return fromStatus;
  const start = Date.parse(job.started_at || '');
  return Number.isFinite(start) ? start : 0;
}

function terminalCompletedSeq(job) {
  if (Number.isInteger(job.completed_seq)) return job.completed_seq;
  if (!TERMINAL_STATUSES.has(job.status) && readFinalStatusMeta(job)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return 0;
}

function pruneOldJobs(state, limit) {
  const { jobs } = state;
  if (!Array.isArray(jobs)) {
    state.jobs = [];
    return [];
  }
  if (limit === 0 || jobs.length <= limit) return [];
  const terminal = [];
  for (let i = 0; i < jobs.length; i++) {
    // Prune under state.lock without slow OS inspection or age-based eviction of live PIDs.
    if (terminalJobOutcome(jobs[i]) || !pidAlive(jobs[i].pid)) {
      terminal.push({
        job: jobs[i],
        idx: i,
        completedMs: terminalCompletedMs(jobs[i]),
        seq: terminalCompletedSeq(jobs[i]),
      });
    }
  }
  if (terminal.length <= limit) return [];
  terminal.sort((a, b) => a.completedMs - b.completedMs || a.seq - b.seq || a.idx - b.idx);
  const evictable = terminal.slice(0, terminal.length - limit).map((e) => e.job);
  const evictedIds = new Set(evictable.map((j) => j.id));
  state.jobs = jobs.filter((j) => !evictedIds.has(j.id));
  return evictable;
}

export function updateTrajectoryState(trajDir, mutator, onRollback) {
  fs.mkdirSync(path.join(trajDir, 'jobs'), { recursive: true });
  const lock = path.join(trajDir, 'state.lock');
  const file = path.join(trajDir, 'state.json');
  return withStateLock(lock, () => {
    let state = { jobs: [], sessions: {} };
    try {
      const parsed = JSON.parse(readTextRetry(file));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Invalid cospan state file: ${file}`);
      }
      state = parsed;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    state.jobs ||= [];
    state.sessions ||= {};
    let result;
    let evicted;
    try {
      result = mutator(state);
      evicted = pruneOldJobs(state, loadJobRetentionLimit(trajDir));
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
      replaceFile(tmp, file);
    } catch (error) {
      // Restore staged artifacts before releasing the lock to another launcher.
      onRollback?.();
      throw error;
    }
    for (const job of evicted) unlinkJobArtifacts(job);
    return result;
  });
}

export function updateState(mutator, root = repoRoot(), onRollback) {
  const result = updateTrajectoryState(workspaceStateDir(root), mutator, onRollback);
  try {
    registerRepoTrajectory(root);
  } catch {}
  return result;
}

export function makeJobId(target) {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:TZ.]/g, '')
    .slice(2, 14);
  return `${target}-${stamp}-${randomUUID().slice(0, 6)}`;
}

export function loadTrajectoryJobs(trajDir, { strict = false } = {}) {
  const file = path.join(trajDir, 'state.json');
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readTextRetry(file));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.jobs)) {
      throw new Error(`Invalid state file structure: ${file}`);
    }
    return parsed.jobs;
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    if (strict) throw err;
    return [];
  }
}

export function lookupJob(id, root = repoRoot()) {
  const localJobs = loadState(root).jobs || [];
  if (!id) {
    const latest = localJobs.at(-1) || null;
    return latest ? { job: latest, root } : null;
  }
  const localJob = localJobs.find((j) => j.id === id);
  if (localJob) return { job: localJob, root };
  for (const entry of resolveFamilyTrajectories(root)) {
    if (entry.is_primary) continue;
    const siblingJob = loadTrajectoryJobs(entry.trajectory_dir).find((j) => j.id === id);
    if (siblingJob) return { job: siblingJob, root: entry.workspace_root };
  }
  return null;
}

export function resolveJob(id, root = repoRoot()) {
  const found = lookupJob(id, root);
  if (!found) {
    die(
      id
        ? `no job "${id}" recorded in this repository`
        : 'no cospan jobs recorded in this repository'
    );
  }
  return found;
}

export function findJob(id, root = repoRoot()) {
  return resolveJob(id, root).job;
}

export function updateJob(jobId, fields, root) {
  return updateState((state) => {
    const job = state.jobs.find((j) => j.id === jobId);
    if (job) Object.assign(job, typeof fields === 'function' ? fields(job) : fields);
    return job;
  }, root);
}

export function completeJobRecord(state, job, fields, finishedAt = new Date().toISOString()) {
  const seq = (Number.isInteger(state.completed_seq) ? state.completed_seq : 0) + 1;
  state.completed_seq = seq;
  Object.assign(job, fields, { finished_at: finishedAt, completed_seq: seq });
  return job;
}

export function finishJob(jobId, bodyOrBuilder, fieldsOrBuilder, root) {
  return updateState((state) => {
    const job = state.jobs.find((j) => j.id === jobId);
    // Reconciliation, deletion and flow relaunch can retire this attempt.
    if (job?.status !== 'running' || job.pid !== process.pid) return null;
    const finishedAt = new Date().toISOString();
    const extra = typeof fieldsOrBuilder === 'function' ? fieldsOrBuilder(job) : fieldsOrBuilder;
    const preview = { ...job, ...extra, finished_at: finishedAt };
    const body = typeof bodyOrBuilder === 'function' ? bodyOrBuilder(preview) : bodyOrBuilder;
    const tmpResult = `${job.result_file}.tmp-${process.pid}`;
    fs.writeFileSync(tmpResult, body);
    replaceFile(tmpResult, job.result_file);
    atomicJSON(job.result_file + '.status.json', {
      status: preview.status,
      reason: preview.reason || null,
      finished_at: finishedAt,
      warnings: Boolean(preview.warnings),
      ...(preview.native ? { native: preview.native } : {}),
    });
    return completeJobRecord(state, job, extra, finishedAt);
  }, root);
}
