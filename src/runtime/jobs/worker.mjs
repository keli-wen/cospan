import fs from 'node:fs';
import path from 'node:path';
import {
  computePorcelainDelta,
  FOOTER_DELTA_HEADER,
  FOOTER_WARNING_HEADER,
  gitBranch,
  gitPorcelain,
  parsePorcelainPaths,
  trackFileContent,
  wrapPrompt,
} from './envelope.mjs';
import { getHarness } from '../harnesses/index.mjs';
import { formatCliFailure } from './diagnostics.mjs';
import { runStreaming } from './stream-worker.mjs';
import { buildSpawnCommand, resolveTargetBinary } from '../targets/registry.mjs';
import { buildTargetEnv } from '../targets/spawn-env.mjs';
import {
  loadEffectiveConfig,
  loadGlobalTargetEnv,
  resolveEffectivePermissions,
  resolveJobModelAndEffort,
} from '../targets/config.mjs';
import { die, durationToMs } from './contract.mjs';
import {
  finishJob,
  makeJobId,
  repoRoot,
  updateJob,
  updateState,
  workspaceStateDir,
} from './store.mjs';
import {
  buildJobArtifactPaths,
  resolveJobAttribution,
  runWorkerLifecycle,
  spawnDetachedWorkerProcess,
} from './worker-shared.mjs';

function buildInitialJobRecord(p) {
  return {
    id: p.id,
    target: p.targetId,
    ...p.baseMeta,
    status: 'running',
    pid: p.pid,
    worker_identity: null,
    started_at: new Date().toISOString(),
    conversation_id: p.conversationId,
    ...(p.continuedFrom ? { continued_from: p.continuedFrom } : {}),
    ...(p.restartedFrom ? { restarted_from: p.restartedFrom } : {}),
    ...p.paths,
  };
}

function resolveRequiredTargetBinary(adapter) {
  const binary = resolveTargetBinary(adapter.id);
  if (!binary) {
    const hint = adapter.installHint || '';
    die(`target CLI "${adapter.id}" is not installed or not found on PATH.\n${hint}`);
  }
  return binary;
}

export function launchDetachedJob(opts) {
  const {
    target,
    prompt,
    readonly,
    permissions = null,
    explicitConfigPath = null,
    raw,
    model,
    effort,
    timeout,
    prior = null,
    conversationId = null,
    continuedFrom = null,
    restartedFrom = null,
    callerHost = null,
    callerSessionId = null,
    env = null,
    flowMeta = null,
    cwd = process.cwd(),
  } = opts;
  const adapter = getHarness(target);
  if (conversationId && adapter.supportsResume === false) {
    die(`target "${adapter.id}" does not support session continuation`);
  }
  const binary = resolveRequiredTargetBinary(adapter);
  const root = repoRoot(cwd);
  const { config } = loadEffectiveConfig({ workspaceRoot: root, explicitConfigPath });
  const effectivePermissions = permissions || resolveEffectivePermissions(config, adapter.id);
  const resolvedCfg = resolveJobModelAndEffort({ adapter, model, effort, config, prior });
  const id = makeJobId(adapter.id);
  const paths = buildJobArtifactPaths(path.join(workspaceStateDir(root), 'jobs'), id);

  const baseMeta = {
    ...(opts.originFlowId ? { origin_flow_id: opts.originFlowId } : {}),
    readonly: Boolean(readonly),
    permissions: effectivePermissions,
    raw: Boolean(raw),
    model: resolvedCfg.model,
    effort: resolvedCfg.effort,
    model_inherit: resolvedCfg.model === null,
    effort_inherit: adapter.id !== 'agy' && resolvedCfg.effort === null,
    timeout,
    cwd,
    ...resolveJobAttribution(callerHost, callerSessionId, flowMeta),
  };
  const spec = {
    id,
    target: adapter.id,
    binary,
    prompt,
    ...baseMeta,
    conversation_id: conversationId,
    continued_from: continuedFrom,
    restarted_from: restartedFrom,
    ...(env ? { env } : {}),
    root,
    created_at: new Date().toISOString(),
  };
  fs.writeFileSync(paths.spec_file, JSON.stringify(spec, null, 2) + '\n');

  const child = spawnDetachedWorkerProcess(id, cwd, paths.log_file);
  const record = buildInitialJobRecord({
    id,
    targetId: adapter.id,
    baseMeta,
    pid: child.pid,
    conversationId,
    continuedFrom,
    restartedFrom,
    paths,
  });

  updateState((state) => {
    state.jobs.push(record);
  }, root);

  return record;
}

function appendWorkspaceDeltaReport(baseDeliverable, spec, delta, initialWarnings) {
  let deliverable = baseDeliverable;
  let hasWarnings = initialWarnings;
  if (spec.readonly && delta.length > 0) {
    hasWarnings = true;
    deliverable +=
      `\n\n---\n${FOOTER_WARNING_HEADER} Job ran with --readonly, ` +
      'but working-tree changes were detected during execution:\n' +
      delta.map((d) => `- ${d}`).join('\n');
  } else if (!spec.readonly && !spec.raw && delta.length > 0) {
    deliverable +=
      `\n\n---\n${FOOTER_DELTA_HEADER}\n` +
      delta
        .slice(0, 50)
        .map((d) => `- ${d}`)
        .join('\n') +
      (delta.length > 50 ? `\n- ... (${delta.length - 50} more)` : '');
  }
  return { deliverable, hasWarnings };
}

function finalizeCompletedWorkerJob({
  jobId,
  spec,
  adapter,
  started,
  beforePorcelain,
  isRewritten,
  runResult,
  root,
}) {
  const delta = computePorcelainDelta(beforePorcelain, gitPorcelain(spec.cwd), isRewritten);
  const warning = runResult.payload?.warning;
  const footer = warning ? `\n\n---\n${FOOTER_WARNING_HEADER} ${warning}` : '';
  const { deliverable, hasWarnings } = appendWorkspaceDeltaReport(
    (runResult.payload?.response || '').trimEnd() + footer,
    spec,
    delta,
    Boolean(runResult.observationWarnings?.length)
  );
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  const effortTag = spec.effort ? ` effort=${spec.effort}` : '';
  const permTag = spec.permissions || 'unrestricted';
  const sessionTag =
    (adapter.supportsResume !== false && runResult.payload?.conversation_id) || 'none';
  process.stderr.write(
    `[cospan] target=${adapter.id} model=${spec.model || 'default'}${effortTag} ` +
      `permissions=${permTag} duration=${elapsed}s session=${sessionTag}\n`
  );

  const job = finishJob(
    jobId,
    deliverable + '\n',
    {
      status: 'done',
      warnings: hasWarnings,
      native: runResult.native,
      ...(runResult.payload?.usage ? { usage: runResult.payload.usage } : {}),
    },
    root
  );
  if (job?.status === 'done' && !job.warnings && job.progress_file) {
    try {
      fs.unlinkSync(job.progress_file);
    } catch {}
  }
}

function rememberWorkerSession(jobId, targetId, convId, root) {
  updateState((state) => {
    const j = state.jobs.find((x) => x.id === jobId);
    if (j?.status !== 'running' || j.pid !== process.pid) return;
    j.conversation_id = convId;
    state.sessions[jobId] = {
      target: targetId,
      conversation_id: convId,
      updated_at: new Date().toISOString(),
    };
  }, root);
}

function buildWorkerTargetEnv(spec) {
  const flowEnv = spec.flow_id
    ? { COSPAN_FLOW_ID: spec.flow_id, COSPAN_PARENT_JOB_ID: spec.id }
    : null;
  const overrides = flowEnv || spec.env ? { ...flowEnv, ...spec.env } : null;
  return buildTargetEnv(process.env, overrides, process.platform, loadGlobalTargetEnv(spec.target));
}

export async function cmdWorker(jobId) {
  const started = Date.now();
  await runWorkerLifecycle(jobId, {
    onError({ error, spec }) {
      if (error.reason === 'target_error' || error.reason === 'missing_result') {
        error.message = formatCliFailure(error.message, spec.binary, {
          adapter: getHarness(spec.target),
          native: error.native,
          permissions: spec.permissions,
          stderr: error.stderr,
        });
      }
    },
    async run({ job, spec, root, signal }) {
      const adapter = getHarness(spec.target);
      const beforePorcelain = gitPorcelain(spec.cwd);
      // A rewritten dirty file keeps its status, so remember contents unless no delta is reported.
      const dirtyPaths =
        spec.readonly || !spec.raw ? parsePorcelainPaths(beforePorcelain) : new Map();
      const isRewritten = trackFileContent(spec.root, dirtyPaths.keys());
      const wrappedPrompt = wrapPrompt({
        prompt: spec.prompt,
        cwd: spec.cwd,
        branch: gitBranch(spec.cwd),
        readonly: spec.readonly,
        preExistingPorcelain: beforePorcelain,
        isContinuation: Boolean(spec.conversation_id),
        raw: spec.raw,
      });
      const inv = adapter.buildInvocation({
        kind: 'send',
        prompt: wrappedPrompt,
        model: spec.model,
        effort: spec.effort,
        timeout: spec.timeout,
        workspace: spec.root,
        readonly: spec.readonly,
        permissions: spec.permissions || 'unrestricted',
        conversationId: spec.conversation_id,
      });
      const spawnCmd = buildSpawnCommand(spec.binary, inv.args);
      const canResume = adapter.supportsResume !== false;
      const rememberSession = canResume
        ? (convId) => rememberWorkerSession(jobId, adapter.id, convId, root)
        : () => {};

      const runResult = await runStreaming({
        adapter,
        binary: spawnCmd.cmd,
        args: spawnCmd.args,
        windowsVerbatimArguments: Boolean(spawnCmd.windowsVerbatimArguments),
        stdinText: inv.stdinText,
        cwd: inv.cwd || spec.cwd,
        env: buildWorkerTargetEnv(spec),
        job,
        budget: durationToMs(spec.timeout),
        signal,
        update: (fields) => updateJob(jobId, fields, root),
        conversation: rememberSession,
      });
      if (canResume && runResult.payload?.conversation_id) {
        rememberSession(runResult.payload.conversation_id);
      }
      if (signal.aborted) {
        throw Object.assign(new Error('Execution canceled.'), {
          reason: 'canceled',
          native: runResult.native,
        });
      }
      finalizeCompletedWorkerJob({
        jobId,
        spec,
        adapter,
        started,
        beforePorcelain,
        isRewritten,
        runResult,
        root,
      });
    },
  });
}
