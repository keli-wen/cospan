import fs from 'node:fs';
import { die } from '../runtime/jobs/contract.mjs';
import { planResume } from '../runtime/flow/checkpoint.mjs';
import { atomicJSON, readTextRetry, replaceFile } from '../runtime/jobs/state-lock.mjs';
import {
  liveJobOutcome,
  reconciledWorkerAlive,
  repoRoot,
  resolveJob,
  sameWorker,
  updateState,
} from '../runtime/jobs/store.mjs';
import { hasRunningDescendants } from '../runtime/jobs/tree.mjs';
import { spawnDetachedWorkerProcess } from '../runtime/jobs/worker-shared.mjs';
import { readTaskPrompt, validateSendTimeout } from './args.mjs';

function resumeOptions(opts) {
  if (opts._.length !== 2) die('flow continue requires <flow-id>');
  if (opts.config || opts.restricted || opts.unrestricted) {
    die('flow continue inherits the original flow permissions and config');
  }
  const extraRounds = Number(opts.extraRounds ?? 0);
  if (
    opts.extraRounds !== undefined &&
    (!/^\d+$/u.test(opts.extraRounds) || !Number.isSafeInteger(extraRounds) || extraRounds < 1)
  ) {
    die('--extra-rounds must be a positive integer');
  }
  const hasPrompt = opts.prompt !== undefined || opts.promptFile !== undefined || opts.stdin;
  return { extraRounds, prompt: hasPrompt ? readTaskPrompt(opts) : null };
}

// Keep the previous attempt recoverable until the new worker's record is published.
// Same-directory renames avoid copying potentially large results into memory.
function stageRelaunch(job, spec, backups) {
  for (const file of [
    job.spec_file,
    job.result_file + '.status.json',
    job.result_file,
    job.progress_file,
    job.spec_file + '.cancel',
  ]) {
    const backup = `${file}.previous-${process.pid}`;
    try {
      replaceFile(file, backup);
      backups.set(file, backup);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  atomicJSON(job.spec_file, spec);
}

function relaunch(job, spec, foreground) {
  const record = {
    ...job,
    status: 'running',
    started_at: new Date().toISOString(),
    timeout: spec.timeout,
    startup_log_offset: fs.statSync(job.log_file, { throwIfNoEntry: false })?.size ?? 0,
    worker_identity: null,
    pid: process.pid,
  };
  for (const key of [
    'completed_seq',
    'finished_at',
    'worker_started_at',
    'worker_reconciled',
    'cancel_requested_at',
    'reason',
    'error',
    'warnings',
    'native',
  ]) {
    delete record[key];
  }
  if (!foreground) {
    const worker = spawnDetachedWorkerProcess(job.id, spec.cwd, job.log_file, '_flow_worker');
    if (!worker.pid) {
      // Node also emits an asynchronous error when spawn fails without a PID.
      worker.once('error', () => {});
      die(`could not launch flow worker for "${job.id}"`);
    }
    record.pid = worker.pid;
  }
  return record;
}

export function continueFlow(opts) {
  const options = resumeOptions(opts);
  const { job, root } = resolveJob(opts._[1]);
  if (job.target !== 'flow') die(`job "${job.id}" is not a flow`);
  const outcome = liveJobOutcome(job);
  const { status } = outcome;
  if (
    status === 'running' ||
    reconciledWorkerAlive(job, outcome) ||
    hasRunningDescendants(job.id, root)
  ) {
    die(`flow "${job.id}" is still running; wait for it or run \`cospan cancel ${job.id}\` first`);
  }
  const spec = JSON.parse(readTextRetry(job.spec_file));
  if (
    !fs.existsSync(spec.cwd) ||
    repoRoot(spec.cwd) !== root ||
    spec.root !== root ||
    spec.id !== job.id
  ) {
    die(`Original flow workspace is missing or changed for "${job.id}"`);
  }
  spec.timeout = validateSendTimeout(opts.timeout, spec.timeout);
  spec.resume = planResume(spec, status, options);
  // Compare and claim under the existing trajectory lock before touching any artifacts.
  const backups = new Map();
  let spawnedPid = null;
  const rollback = () => {
    if (spawnedPid) {
      try {
        process.kill(spawnedPid, 'SIGTERM');
      } catch {}
      spawnedPid = null;
    }
    for (const [file, backup] of backups) {
      try {
        replaceFile(backup, file);
      } catch (error) {
        process.stderr.write(
          `cospan warning: could not restore previous attempt: ${error.message}\n`
        );
      }
    }
  };
  const record = updateState(
    (state) => {
      const index = state.jobs.findIndex((j) => j.id === job.id);
      const current = state.jobs[index];
      if (
        !current ||
        !sameWorker(current, job) ||
        current.completed_seq !== job.completed_seq ||
        current.status !== job.status
      ) {
        die(`flow "${job.id}" is already running or changed; check its status`);
      }
      stageRelaunch(current, spec, backups);
      const running = relaunch(current, spec, opts.foreground);
      if (!opts.foreground) spawnedPid = running.pid;
      state.jobs.splice(index, 1);
      state.jobs.push(running);
      return running;
    },
    root,
    rollback
  );
  for (const backup of backups.values()) {
    try {
      fs.unlinkSync(backup);
    } catch (error) {
      process.stderr.write(`cospan warning: could not remove previous attempt: ${error.message}\n`);
    }
  }
  return { id: job.id, record, spec };
}
