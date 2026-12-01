import fs from 'node:fs';
import { collectUniqueWaitIds, waitForBatchJobs } from '../batch-wait.mjs';
import { processIdentity } from '../process-tree.mjs';
import { DEFAULT_WAIT_TIMEOUT, die, durationToMs, JOB_EXIT_CODES } from '../cli-args.mjs';
import { renderJobResponse } from '../job-diagnostics.mjs';
import { fileExistsRetry } from '../state-lock.mjs';
import {
  findJob,
  liveJobStatus,
  loadState,
  lookupJob,
  pidAlive,
  refreshJobs,
  repoRoot,
  resolveJob,
  updateState,
} from '../job-store.mjs';

const SIGNAL_CANCEL_GRACE_MS = 10_000;

function attachSignalCancel(jobId, getRoot) {
  const state = { triggered: false, signaledWorker: false, deadline: null };
  const onSignal = () => {
    if (state.triggered) {
      process.exit(JOB_EXIT_CODES.canceled);
    }
    state.triggered = true;
    state.deadline = Date.now() + SIGNAL_CANCEL_GRACE_MS;
    try {
      const res = requestSafeJobCancellation(jobId, getRoot());
      if (res.ok && res.changed && res.job?.worker_started_at) {
        terminateVerifiedWorker(res.job);
        state.signaledWorker = true;
      }
    } catch {}
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  return {
    state,
    detach() {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    },
  };
}

export async function waitForSingleJob(
  id,
  { root = repoRoot(), budget, cancelOnSignal = false } = {}
) {
  let jobRoot = root;
  const findTarget = () => {
    const found = lookupJob(id, jobRoot);
    if (found) jobRoot = found.root;
    return found?.job || null;
  };
  let job = findTarget();
  if (!job)
    die(id ? `no job "${id}" in this repository` : 'no cospan jobs recorded in this repository');

  const sig = cancelOnSignal ? attachSignalCancel(job.id, () => jobRoot) : null;
  try {
    const pollMs = 200;
    const start = Date.now();
    let status = liveJobStatus(job);
    while (status === 'running') {
      const limit = sig?.state.deadline ?? start + budget;
      const remaining = limit - Date.now();
      if (remaining <= 0) break;
      await new Promise((r) => setTimeout(r, Math.min(pollMs, remaining)));
      job = findTarget();
      if (!job) die('job record disappeared from state.json');
      status = liveJobStatus(job);
      if (sig?.state.triggered && !sig.state.signaledWorker && status === 'running') {
        if (job.worker_started_at) {
          terminateVerifiedWorker(job);
          sig.state.signaledWorker = true;
        }
      }
    }
    return renderJobResponse(job, { root: jobRoot });
  } finally {
    sig?.detach();
  }
}

export async function cmdWait(opts) {
  const ids = collectUniqueWaitIds(opts);
  const timeout = opts.timeout || DEFAULT_WAIT_TIMEOUT;
  const budget = durationToMs(timeout);
  if (!Number.isFinite(budget) || budget < 0)
    die(`invalid --timeout "${timeout}" (examples: 100s, 20m)`);

  const jobRoot = repoRoot();
  if (ids.length > 1) {
    return waitForBatchJobs(ids, { root: jobRoot, budget });
  }
  return waitForSingleJob(ids[0] || null, { root: jobRoot, budget });
}

export function cmdObserve(opts) {
  const id = opts._[0] || opts.id || null;
  const { job, root } = resolveJob(id);
  renderJobResponse(job, { observeOnly: true, root });
}

export function cmdResult(opts) {
  const root = repoRoot();
  const id = opts._[0] || opts.id || null;
  let jobRoot = root;
  let job = null;
  if (id) {
    const found = lookupJob(id, root);
    if (found) {
      job = { ...found.job, status: liveJobStatus(found.job) };
      jobRoot = found.root;
    }
  } else {
    const state = loadState(root);
    refreshJobs(state);
    job = [...(state.jobs || [])].reverse().find((j) => j.status !== 'running') || null;
  }
  if (!job)
    die(id ? `no job "${id}" in this repository` : 'no finished cospan jobs in this repository');
  if (job.status === 'running') {
    die(
      `job ${job.id} is still running — collect with \`cospan wait ${job.id}\` ` +
        `or peek with \`cospan observe ${job.id}\``
    );
  }
  if (!fileExistsRetry(job.result_file)) {
    die(`job ${job.id} (${job.status}) has no stored result. Log: ${job.log_file}`);
  }
  renderJobResponse(job, { root: jobRoot });
  process.exitCode = job.status === 'attention' ? 5 : 0;
}

export function cmdStatus(opts) {
  const root = repoRoot();
  const id = opts._[0] || opts.id || null;

  if (id) {
    const found = lookupJob(id, root);
    if (!found) die(`no job "${id}" in this repository`);
    const job = { ...found.job, status: liveJobStatus(found.job) };
    process.stdout.write(JSON.stringify(job, null, 2) + '\n');
    process.exitCode = JOB_EXIT_CODES[job.status] ?? 1;
    return;
  }

  const state = loadState(root);
  refreshJobs(state);
  const jobs = state.jobs || [];

  if (!jobs.length) {
    process.stdout.write('No cospan jobs recorded in this repository.\n');
    return;
  }
  process.stdout.write('id | target | access | status | started | finished\n');
  for (const j of jobs.slice(-20)) {
    const access = j.readonly ? 'readonly' : 'writable';
    const finished = j.finished_at || '-';
    process.stdout.write(
      `${j.id} | ${j.target} | ${access} | ${j.status} | ${j.started_at} | ${finished}\n`
    );
  }
}

function checkMatchingWorkerIdentity(targetJob, preChecked) {
  const identity = targetJob.worker_identity;
  if (!identity) return { ok: true };
  const current = preChecked && preChecked.pid === targetJob.pid ? preChecked.identity : null;
  if (identity.pid !== targetJob.pid || (current && identity.born !== current.born)) {
    return {
      ok: false,
      error: 'worker identity no longer matches this job; refusing to signal a reused PID',
    };
  }
  return { ok: true };
}

export function requestSafeJobCancellation(
  id,
  root,
  { getProcessIdentity = processIdentity } = {}
) {
  const preJob = (loadState(root).jobs || []).find((j) => j.id === id) || null;
  const preChecked =
    preJob?.worker_identity && liveJobStatus(preJob) === 'running'
      ? { pid: preJob.pid, identity: getProcessIdentity(preJob.pid) }
      : null;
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
    const status = liveJobStatus(targetJob);
    if (status !== 'running') {
      return { ok: true, changed: false, job: targetJob, status };
    }
    if (!targetJob.spec_file) {
      return { ok: false, status, error: 'job has no spec_file cancellation channel' };
    }
    const idCheck = checkMatchingWorkerIdentity(targetJob, preChecked);
    if (!idCheck.ok) {
      return { ok: false, status, error: idCheck.error };
    }
    targetJob.cancel_requested_at ||= new Date().toISOString();
    fs.writeFileSync(targetJob.spec_file + '.cancel', targetJob.cancel_requested_at);
    return { ok: true, changed: true, job: targetJob, status };
  }, root);
}

export function terminateVerifiedWorker(job) {
  // Worker registers SIGTERM handlers right before publishing worker_started_at;
  // gating on it avoids killing a booting worker before it can write a canceled report.
  if (!job.worker_started_at) return;
  if (!job.worker_identity || process.platform === 'win32') return;
  const current = processIdentity(job.pid);
  if (
    current &&
    current.pid === job.worker_identity.pid &&
    current.born === job.worker_identity.born
  ) {
    try {
      process.kill(current.pid, 'SIGTERM');
    } catch {}
  }
}

export async function cmdCancel(opts) {
  const id = opts._[0] || opts.id;
  if (!id) die('`cancel` requires a job id (see `cospan status`)');
  const found = lookupJob(id, repoRoot());
  if (!found) die(`no job "${id}" in this repository`);
  const targetRoot = found.root;
  const res = requestSafeJobCancellation(id, targetRoot);
  if (!res.ok) die(res.error);

  if (!res.changed) {
    process.stdout.write(`Job ${id} is not running (status: ${res.status}).\n`);
    return;
  }

  terminateVerifiedWorker(res.job);

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const current = findJob(id, targetRoot);
    const status = liveJobStatus(current);
    if (status === 'canceled' && !pidAlive(current.pid)) {
      process.stdout.write(`Canceled job ${id} (pid ${res.job.pid}).\n`);
      return;
    }
    if (status !== 'running' && status !== 'canceled') {
      die(
        `Cancellation requested, but job transitioned to ${status}; ` +
          `inspect \`cospan observe ${id}\`.`
      );
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  die(
    'Cancellation requested, but worker has not published a terminal report yet; ' +
      `inspect \`cospan observe ${id}\`.`
  );
}
