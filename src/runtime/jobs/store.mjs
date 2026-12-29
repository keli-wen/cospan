import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import {
  loadEventCompactionThreshold,
  loadJobRetentionLimit,
  workspaceTrajectoryDir,
} from '../targets/config.mjs';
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
import { die } from './contract.mjs';

const TERMINAL_STATUSES = new Set(['done', 'canceled', 'error', 'attention']);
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

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function readFinalStatusMeta(job) {
  if (!job?.result_file) return null;
  try {
    return JSON.parse(readTextRetry(job.result_file + '.status.json'));
  } catch {
    return null;
  }
}

export const PID_REUSED_ERROR = Object.freeze({ status: 'error', reason: 'worker_pid_reused' });

function indexProcesses() {
  return new Map((processTable() || []).map((row) => [row.pid, row]));
}

// Each delete or descendant scan gets a fresh, lazy table. Linux looks up
// individual PIDs through procfs or legacy ps with the saved birth time.
export function workerIdentitySnapshot() {
  if (process.platform === 'linux') return processIdentity;
  let byPid;
  return (pid) => (byPid ??= indexProcesses()).get(pid);
}

let snapshot;
function polledIdentity(job) {
  const options = { expectedBorn: job.worker_identity.born };
  if (process.platform === 'linux') return processIdentity(job.pid, options);
  const now = Date.now();
  if (!snapshot || now >= snapshot.expires || now < snapshot.at) {
    // A slow PowerShell query can itself take longer than the cache lifetime.
    const byPid = indexProcesses();
    snapshot = { at: now, expires: Date.now() + 2000, byPid };
  } else {
    const workerStart = Date.parse(job.worker_started_at);
    const started = Number.isFinite(workerStart) ? workerStart : Date.parse(job.started_at);
    if (!Number.isFinite(started)) return processIdentity(job.pid, options);
    if (started >= snapshot.at) return null;
  }
  return snapshot.byPid.get(job.pid);
}

export function workerPidReused(job, getProcessIdentity) {
  // A flow can inherit a child's failure reason. Only its own identity proves reuse.
  const expected = job.worker_identity;
  if (!expected?.born || expected.born === 'unknown' || expected.pid !== job.pid) return false;
  const current = getProcessIdentity
    ? getProcessIdentity(job.pid, { expectedBorn: expected.born })
    : polledIdentity(job);
  return current?.pid === job.pid && compareProcessIdentity(current, expected) === 'mismatch';
}

export function sameWorker(job, previous) {
  return (
    job.pid === previous?.pid &&
    job.worker_identity?.pid === previous?.worker_identity?.pid &&
    job.worker_identity?.born === previous?.worker_identity?.born
  );
}

export function workerAlive(job) {
  return pidAlive(job?.pid) && !workerPidReused(job);
}

// Safe under state.lock: no process table lookup. Pruning conservatively retains
// live PIDs until a writer has reconciled a confirmed mismatch.
export function recordedJobStatus(job) {
  if (TERMINAL_STATUSES.has(job.status)) return job.status;
  const final = readFinalStatusMeta(job);
  if (final && TERMINAL_STATUSES.has(final.status)) return final.status;
  if (pidAlive(job.pid)) return 'running';
  return !job.spec_file && fileExistsRetry(job.result_file) ? 'done' : 'crashed';
}

export function liveJobOutcome(job) {
  const status = recordedJobStatus(job);
  return status === 'running' && workerPidReused(job) ? PID_REUSED_ERROR : { status };
}

export function liveJobStatus(job) {
  return liveJobOutcome(job).status;
}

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
    old.events_file ? `${old.events_file}.gz` : null,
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

function sortedTerminalJobs(jobs) {
  const terminal = [];
  for (let i = 0; i < jobs.length; i++) {
    if (recordedJobStatus(jobs[i]) !== 'running') {
      terminal.push({
        job: jobs[i],
        idx: i,
        completedMs: terminalCompletedMs(jobs[i]),
        seq: terminalCompletedSeq(jobs[i]),
      });
    }
  }
  terminal.sort((a, b) => a.completedMs - b.completedMs || a.seq - b.seq || a.idx - b.idx);
  return terminal;
}

function pruneOldJobs(state, limit) {
  const { jobs } = state;
  if (!Array.isArray(jobs)) {
    state.jobs = [];
    return [];
  }
  if (limit === 0 || jobs.length <= limit) return [];
  const terminal = sortedTerminalJobs(jobs);
  if (terminal.length <= limit) return [];
  const evictable = terminal.slice(0, terminal.length - limit).map((e) => e.job);
  const evictedIds = new Set(evictable.map((j) => j.id));
  state.jobs = jobs.filter((j) => !evictedIds.has(j.id));
  return evictable;
}

function collectCompactableJobs(state, compactAfter) {
  const { jobs } = state;
  if (compactAfter === 0 || !Array.isArray(jobs) || jobs.length <= compactAfter) return [];
  const terminal = sortedTerminalJobs(jobs);
  if (terminal.length <= compactAfter) return [];
  return terminal
    .slice(0, terminal.length - compactAfter)
    .map((e) => e.job)
    .filter((j) => j.events_file && (TERMINAL_STATUSES.has(j.status) || !pidAlive(j.pid)));
}

export function compactJobEventsFile(eventsFile) {
  if (!eventsFile || !fileExistsRetry(eventsFile)) return false;
  const gzFile = `${eventsFile}.gz`;
  const tmpFile = `${gzFile}.tmp-${process.pid}`;
  try {
    const raw = fs.readFileSync(eventsFile);
    const compressed = zlib.gzipSync(raw);
    fs.writeFileSync(tmpFile, compressed);
    replaceFile(tmpFile, gzFile);
  } catch {
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
    return false;
  }
  try {
    fs.unlinkSync(eventsFile);
  } catch {}
  return true;
}

export function updateTrajectoryState(trajDir, mutator, onRollback) {
  fs.mkdirSync(path.join(trajDir, 'jobs'), { recursive: true });
  const lock = path.join(trajDir, 'state.lock');
  const file = path.join(trajDir, 'state.json');
  let toCompact = [];
  const result = withStateLock(lock, () => {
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
    let res;
    let evicted;
    try {
      res = mutator(state);
      evicted = pruneOldJobs(state, loadJobRetentionLimit(trajDir));
      toCompact = collectCompactableJobs(state, loadEventCompactionThreshold(trajDir));
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
      replaceFile(tmp, file);
    } catch (error) {
      // Restore staged artifacts before releasing the lock to another launcher.
      onRollback?.();
      throw error;
    }
    for (const job of evicted) unlinkJobArtifacts(job);
    return res;
  });
  for (const job of toCompact) compactJobEventsFile(job.events_file);
  return result;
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
  const current = findJob(jobId, root);
  const finishedAt = new Date().toISOString();
  const extra = typeof fieldsOrBuilder === 'function' ? fieldsOrBuilder(current) : fieldsOrBuilder;
  const preview = { ...current, ...extra, finished_at: finishedAt };
  const body = typeof bodyOrBuilder === 'function' ? bodyOrBuilder(preview) : bodyOrBuilder;

  const tmpResult = `${current.result_file}.tmp-${process.pid}`;
  fs.writeFileSync(tmpResult, body);
  replaceFile(tmpResult, current.result_file);

  atomicJSON(current.result_file + '.status.json', {
    status: preview.status,
    reason: preview.reason || null,
    finished_at: finishedAt,
    warnings: Boolean(preview.warnings),
    ...(preview.native ? { native: preview.native } : {}),
  });

  return updateState((state) => {
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job) return null;
    return completeJobRecord(state, job, extra, finishedAt);
  }, root);
}
