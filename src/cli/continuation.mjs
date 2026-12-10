import path from 'node:path';
import { workspaceTrajectoryDir } from '../runtime/targets/config.mjs';
import { die } from '../runtime/jobs/contract.mjs';
import { resolveFamilyTrajectories } from '../runtime/jobs/repo-family.mjs';
import { liveJobStatus, loadState, lookupJob } from '../runtime/jobs/store.mjs';
import { aliasRef, readCodexLedger } from '../runtime/jobs/codex-session-ledger.mjs';
import { assertResumable } from '../runtime/jobs/codex-session-claims.mjs';

function aliasJob(alias, key, entry) {
  const { job_id, workspace_root, ...metadata } = alias;
  return {
    root: workspace_root,
    job: {
      ...metadata,
      id: job_id,
      status: 'done',
      target: 'codex',
      conversation_id: entry.thread_id,
      codex_session_key: key,
    },
  };
}

function findEvictedJob(id, root) {
  const family = resolveFamilyTrajectories(root);
  const trajectories = new Set(family.map((row) => path.resolve(row.trajectory_dir)));
  const refs = new Set([...trajectories].map((trajectory) => aliasRef(id, trajectory)));
  for (const [key, entry] of Object.entries(readCodexLedger().entries)) {
    const alias = entry.aliases?.find(
      (row) => row.job_id === id && trajectories.has(row.trajectory_dir)
    );
    if (alias) {
      assertResumable(entry);
      return aliasJob(alias, key, entry);
    }
    if (entry.status === 'deleted' && entry.alias_refs.some((ref) => refs.has(ref))) {
      assertResumable(entry);
    }
  }
  die(`no job "${id}" recorded in this repository`);
}

function resumable(entry) {
  return entry && ['tracked', 'failed', 'untracked'].includes(entry.status);
}

function continuationEntries(target, latest) {
  try {
    return readCodexLedger().entries;
  } catch (error) {
    if (target === 'codex' || !latest || latest.codex_session_key) throw error;
    return null;
  }
}

const newestFirst = (a, b) => String(b.started_at).localeCompare(String(a.started_at));

function lastResumable(root, target) {
  const stored = loadState(root).jobs || [];
  const jobs = [...stored]
    .reverse()
    .filter(
      (job) =>
        (!target || job.target === target) &&
        job.conversation_id &&
        liveJobStatus(job) !== 'running'
    );
  if (target && target !== 'codex') return jobs[0];
  jobs.sort(newestFirst);
  const entries = continuationEntries(target, jobs[0]);
  if (!entries) return jobs[0];
  const trajectory = path.resolve(workspaceTrajectoryDir(root));
  const runningOrStoredIds = new Set(stored.map((job) => job.id));
  const candidates = jobs.filter((job) => {
    if (!job.codex_session_key) return true;
    const entry = entries[job.codex_session_key];
    return Boolean(entry && resumable(entry));
  });
  for (const [key, entry] of Object.entries(entries)) {
    if (!resumable(entry)) continue;
    for (const alias of entry.aliases) {
      if (alias.trajectory_dir !== trajectory || runningOrStoredIds.has(alias.job_id)) continue;
      candidates.push(aliasJob(alias, key, entry).job);
    }
  }
  return candidates.sort(newestFirst)[0];
}

export function resolveContinuationSourceJob(opts, root) {
  if (!opts.last) {
    const id = opts.id || opts._[0];
    if (!id) die('`continue` requires `--id <job-id>` or `--last`');
    return lookupJob(id, root) || findEvictedJob(id, root);
  }
  const job = lastResumable(root, opts.to?.toLowerCase());
  if (!job) {
    die(
      opts.to
        ? `no previous resumable "${opts.to}" job found in this workspace`
        : 'no previous resumable cospan job found in this workspace'
    );
  }
  return { job, root };
}
