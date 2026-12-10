import { die } from '../runtime/jobs/contract.mjs';
import { repoRoot } from '../runtime/jobs/store.mjs';
import { loadEffectiveConfig } from '../runtime/targets/config.mjs';
import {
  previewCodexSessions,
  pruneCodexSessions,
  runAutomaticCodexGc,
} from '../runtime/jobs/codex-session-gc.mjs';
import { untrackCodexSession } from '../runtime/jobs/codex-session-ledger.mjs';

function writeJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printPreview(report) {
  const { sessions, enabled, diagnostics } = report;
  process.stdout.write(`Codex session retention: ${enabled ? 'enabled' : 'disabled'}\n`);
  for (const message of diagnostics) process.stdout.write(`  ${message}\n`);
  for (const row of sessions) {
    const retry = row.next_retry_at ? ` retry=${new Date(row.next_retry_at).toISOString()}` : '';
    const defer = row.deferred_until ? ` defer=${new Date(row.deferred_until).toISOString()}` : '';
    process.stdout.write(
      `${row.thread_id} ${row.home} aliases=${row.alias_count} ${row.status} ` +
        `${row.eligible ? 'eligible' : row.skip_reason} ` +
        `last=${row.last_outcome || '-'}${retry}${defer}\n`
    );
  }
}

function printPrune(report) {
  process.stdout.write(`Codex prune: ${report.ok ? 'complete' : 'follow-up required'}\n`);
  for (const row of report.outcomes) {
    const detail = row.error || row.reason;
    process.stdout.write(
      `${row.thread_id} ${row.home} ${row.outcome}${detail ? ` (${detail})` : ''}\n`
    );
  }
  for (const row of report.protected) {
    process.stdout.write(`${row.thread_id} ${row.home} protected (${row.skip_reason})\n`);
  }
  for (const row of report.skipped_homes) process.stdout.write(`${row.home}: ${row.reason}\n`);
  for (const row of report.errors) {
    process.stdout.write(`${row.home ? `${row.home}: ` : ''}${row.error}\n`);
  }
}

function sessionAction(opts) {
  const [action, id, ...extra] = opts._;
  if (
    !['list', 'prune', 'untrack'].includes(action) ||
    extra.length ||
    (action === 'untrack') !== Boolean(id)
  ) {
    die('usage: cospan sessions list | prune [--dry-run] | untrack <job-id-or-thread-uuid>');
  }
  if (opts.to && opts.to.toLowerCase() !== 'codex') die('sessions only supports --to codex');
  if (action !== 'prune' && (opts.dryRun || opts.retryFailed)) {
    die('--dry-run and --retry-failed are only valid for sessions prune');
  }
  return { action, id };
}

export async function cmdSessions(opts) {
  const { action, id } = sessionAction(opts);
  if (action === 'untrack') {
    const threadId = untrackCodexSession(id);
    if (opts.json) writeJson({ status: 'untracked', thread_id: threadId || id });
    else process.stdout.write(`Untracked Codex session ${threadId || id}.\n`);
    return;
  }
  const { config, retention } = loadEffectiveConfig({
    workspaceRoot: repoRoot(),
    explicitConfigPath: opts.config,
  });
  const policy = config.sessionRetention.codex;
  const options = { retryFailed: opts.retryFailed };
  const preview = {
    enabled: retention.trusted.enabled && policy.enabled,
    diagnostics: retention.errors,
    sessions: previewCodexSessions(policy, options),
  };
  if (action === 'list' || opts.dryRun) {
    if (opts.json) writeJson(preview);
    else printPreview(preview);
    if (action === 'prune' && retention.errors.length) process.exitCode = 1;
    return;
  }
  if (retention.errors.length) die(retention.errors.join('; '));
  if (!preview.enabled) die('live prune requires enabled Codex retention in global config');
  const report = await pruneCodexSessions(policy, options);
  report.protected = preview.sessions.filter((row) =>
    ['active_claim', 'min_idle', 'backoff', 'deferred', 'deleting'].includes(row.skip_reason)
  );
  if (opts.json) writeJson(report);
  else printPrune(report);
  if (!report.ok) process.exitCode = 1;
}

export async function cmdAutomaticSessionsGc() {
  const report = await runAutomaticCodexGc();
  if (report && !report.ok) process.exitCode = 1;
}
