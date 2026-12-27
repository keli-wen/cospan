import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createActivityTracker } from '../observation.mjs';
import { loadEffectiveConfig, workspaceTrajectoryDir } from '../targets/config.mjs';
import { buildSpawnCommand, resolveTargetBinary } from '../targets/registry.mjs';
import {
  NATIVE_DSH_EFFORTS,
  extractDshAgentDefaultModelFromText,
  inheritedDshPatch,
  modelFromDshConfig,
  readDshProfilePatch,
} from './dsh-profile.mjs';
import {
  createSessionCapturer,
  normalizeHarnessEffort,
  replayForegroundNdjson,
  resolveHarnessModelAndEffort,
} from './shared.mjs';
import { createStreamOutcome } from './stream-outcome.mjs';

export { extractDshAgentDefaultModelFromText } from './dsh-profile.mjs';

const MAX_RETAINED_PATCHES = 20;
const MODEL_ID = 'agent-default-model';

const DSH_EFFORT = {
  targetId: 'dsh',
  validEfforts: NATIVE_DSH_EFFORTS,
  expectedLabel: 'off|low|medium|high|xhigh|max',
  aliases: {
    none: { to: 'off' },
    minimal: { to: 'off' },
    medium: {
      to: 'high',
      warn:
        'cospan: dsh uses off|low|high|max reasoningEffort; ' + 'mapping --effort medium -> high\n',
    },
    xhigh: {
      to: 'max',
      warn:
        'cospan: dsh uses off|low|high|max reasoningEffort; ' + 'mapping --effort xhigh -> max\n',
    },
  },
};

export function normalizeDshEffort(effort, fallback) {
  return normalizeHarnessEffort(effort, fallback, DSH_EFFORT);
}

function encodeDshModelWithProvider(mappedModel, provider) {
  if (!mappedModel || mappedModel.includes('/')) return mappedModel;
  return provider && provider !== 'deepseek-official' ? `${provider}/${mappedModel}` : mappedModel;
}

export function resolveDshModelAndEffort(options = {}) {
  return resolveHarnessModelAndEffort({
    ...options,
    ...DSH_EFFORT,
    defaultSendModel: 'inherit',
    defaultSendEffort: 'inherit',
    defaultAskEffort: 'inherit',
    transformModel: (model, defaults) => encodeDshModelWithProvider(model, defaults.provider),
  });
}

function splitProviderAndModel(modelSpec, workspace) {
  if (modelSpec.includes('/')) {
    const slash = modelSpec.indexOf('/');
    return { provider: modelSpec.slice(0, slash), model: modelSpec.slice(slash + 1) };
  }
  const cfgProvider = loadEffectiveConfig({ workspaceRoot: workspace }).config?.defaults?.dsh
    ?.provider;
  return {
    provider: cfgProvider || 'deepseek-official',
    model: modelSpec,
  };
}

export function dshHomeDir() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function inheritedDshProfile(dshHome, needsModel) {
  const desktop = readDshProfilePatch(dshHome, 'desktop');
  if (desktop === undefined) return readDshProfilePatch(dshHome, 'web');
  if (!needsModel || modelFromDshConfig(desktop?.get(MODEL_ID)?.config)) return desktop;
  const web = readDshProfilePatch(dshHome, 'web');
  return modelFromDshConfig(web?.get(MODEL_ID)?.config) ? web : desktop;
}

function probeDshProfileDefaultModel(workspace) {
  const binary = resolveTargetBinary('dsh');
  if (!binary) return null;
  const spawnCmd = buildSpawnCommand(binary, ['--profile', 'headless', '--dump-config']);
  const res = spawnSync(spawnCmd.cmd, spawnCmd.args, {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    windowsVerbatimArguments: Boolean(spawnCmd.windowsVerbatimArguments),
  });
  if (res.error || res.status !== 0) return null;
  return extractDshAgentDefaultModelFromText(res.stdout);
}

function resolveDshPatchTarget({ model, effort, workspace }, dshHome, config, hasRoutes) {
  if (model) return splitProviderAndModel(model, workspace);
  const configured = modelFromDshConfig(config);
  if (configured) return configured;
  const shouldProbe =
    hasRoutes || (effort && fs.existsSync(path.join(dshHome, 'profiles', 'headless')));
  const target = shouldProbe ? probeDshProfileDefaultModel(workspace) : null;
  if (target || !effort) return target;
  throw new Error(
    `cannot apply --effort "${effort}" for dsh when model is "inherit" because no configured ` +
      `provider/model was found in ${dshHome}; configure agent-default-model in ${dshHome} or ` +
      'pass an explicit --model (e.g. flash, pro, or <provider>/<model>)'
  );
}

function pruneOldPatchFiles(patchesDir) {
  try {
    const files = fs
      .readdirSync(patchesDir)
      .filter((f) => f.startsWith('dsh-patch-') && f.endsWith('.json'))
      .sort();
    for (const stale of files.slice(0, Math.max(0, files.length - MAX_RETAINED_PATCHES))) {
      fs.unlinkSync(path.join(patchesDir, stale));
    }
  } catch {}
}

export function writeDshModelPatchFile({ workspace, model, effort }) {
  const dshHome = dshHomeDir();
  const explicit = [readDshProfilePatch(dshHome), readDshProfilePatch(dshHome, 'headless')];
  const modelOwner = explicit.find((layer) => layer === null || layer?.has(MODEL_ID));
  const source = inheritedDshProfile(dshHome, !model && effort && modelOwner === undefined);
  const entries = [...(source?.values() || [])].filter(
    ({ id }) => !explicit.some((layer) => layer === null || layer?.has(id))
  );
  const modelLayer = modelOwner === undefined ? source : modelOwner;
  const config = modelLayer?.get(MODEL_ID)?.config;
  const hasRoutes = entries.some(({ id }) => id !== MODEL_ID);
  const target = resolveDshPatchTarget({ model, effort, workspace }, dshHome, config, hasRoutes);
  const patches = new Map();
  for (const entry of entries) {
    const patch = inheritedDshPatch(entry, target?.provider);
    if (patch) patches.set(entry.id, patch);
  }
  if (model || effort) {
    const reasoningEffort =
      effort || (NATIVE_DSH_EFFORTS.has(config?.reasoningEffort) && config.reasoningEffort);
    patches.set(MODEL_ID, {
      id: MODEL_ID,
      config: { ...target, ...(typeof reasoningEffort === 'string' ? { reasoningEffort } : {}) },
    });
  }
  if (!patches.size) return null;
  const patchesDir = path.join(workspaceTrajectoryDir(workspace), 'patches');
  fs.mkdirSync(patchesDir, { recursive: true });
  const rand = Math.random().toString(36).slice(2, 8);
  const filename = `dsh-patch-${Date.now()}-${process.pid}-${rand}.json`;
  const patchPath = path.join(patchesDir, filename);
  fs.writeFileSync(patchPath, JSON.stringify([...patches.values()], null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  pruneOldPatchFiles(patchesDir);
  return patchPath;
}

function extractDshTouchedFiles(toolName, input) {
  if (!/write|edit|patch/i.test(String(toolName || '')) || !input || typeof input !== 'object')
    return [];
  const candidate = input.path || input.file_path || input.filePath;
  return typeof candidate === 'string' && candidate ? [candidate] : [];
}

function resolveDshEventToolId(event) {
  return event.id || event.callId || event.toolCallId || 'dsh_tool';
}

function resolveDshEventToolName(event, fallback) {
  return event.name || event.tool || event.toolName || fallback;
}

function projectDshToolCall(event, ctx) {
  const id = resolveDshEventToolId(event);
  const name = resolveDshEventToolName(event, 'tool');
  const input = event.input ?? event.args ?? event.arguments;
  ctx.toolNames.set(id, name);
  ctx.tracker.upsertActivity({
    key: id,
    tool: name,
    status: 'running',
    input,
    touchedFiles: extractDshTouchedFiles(name, input),
  });
}

function projectDshToolResult(event, ctx) {
  const id = resolveDshEventToolId(event);
  const name = resolveDshEventToolName(event, ctx.toolNames.get(id) || 'tool');
  const isErr = Boolean(event.isError || event.is_error || event.error);
  ctx.tracker.upsertActivity({
    key: id,
    tool: name,
    status: isErr ? 'error' : 'done',
    output: event.error ?? event.output ?? event.result ?? event.content,
  });
}

const TERMINAL_DSH_TYPES = new Set(['final', 'result', 'done', 'turn/end']);
const TEXT_DSH_TYPES = new Set(['text', 'message', 'assistant_message', 'assistant/message']);
const TOOL_CALL_DSH_TYPES = new Set(['tool_call', 'tool/call']);
const TOOL_RESULT_DSH_TYPES = new Set(['tool_result', 'tool/result']);

function extractDshTextPayload(event) {
  for (const key of ['text', 'result', 'response', 'answer', 'output', 'content']) {
    if (typeof event?.[key] === 'string') return event[key];
  }
  return null;
}

function cleanDshStderr(stderr) {
  return String(stderr || '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l && !l.startsWith('dsh: reasoning:'))
    .join('\n');
}

function pickDshErrorText(candidates, fallback = 'DeepSeek Harness turn ended with error.') {
  for (const raw of candidates) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text) return text;
  }
  return fallback;
}

function extractDshTerminalError(event) {
  if (event?.reason?.kind === 'error') {
    return pickDshErrorText(
      [
        event.reason.error,
        event.reason.error?.message,
        event.reason.message,
        event.message,
        event.text,
      ],
      ''
    );
  }
  const explicitError = pickDshErrorText([event?.error, event?.error?.message], null);
  if (explicitError) return explicitError;
  if (event?.isError === true || event?.is_error === true) {
    return pickDshErrorText([event.message, event.text], '');
  }
  return null;
}

function applyDshTerminalEvent(event, { tracker, outcome, session }) {
  const terminalError = extractDshTerminalError(event);
  if (terminalError !== null) {
    outcome.markTerminalFailure(terminalError, undefined, { override: true });
    return;
  }
  const text = outcome.confirmCompletion({
    reply: extractDshTextPayload(event),
    usage: event.usage,
    conversationId: session.id,
  });
  if (text !== undefined)
    tracker.updateText({ key: `${session.id || 'dsh'}:final`, text, status: 'done' });
}

export const dshAdapter = {
  id: 'dsh',

  humanResumeCommand(conversationId, jobId) {
    return conversationId && jobId ? `cospan continue --id ${jobId} --wait --stdin` : null;
  },

  formatFailureHint({
    message = '',
    native,
    permissions,
    stderr = '',
    platform = process.platform,
  } = {}) {
    if (platform !== 'win32' || permissions !== 'restricted') return null;
    const isDllInitFailed =
      native?.exit_code === 3221225794 ||
      native?.exit_code === -1073741502 ||
      /(?<![\w-])(?:0xc0000142|3221225794|-1073741502)\b/i.test(`${message}\n${stderr}`);
    if (!isDllInitFailed) return null;
    return (
      'Known upstream DSH Windows ACL sandbox limitation: child processes ' +
      'without an inherited console can fail with 0xC0000142. Check for a newer DSH build ' +
      'or temporarily use the default --unrestricted mode for trusted tasks.'
    );
  },

  resolveConfig({ kind = 'send', model, effort, config } = {}) {
    return resolveDshModelAndEffort({ kind, model, effort, config });
  },

  buildInvocation({
    kind = 'send',
    prompt,
    model = null,
    effort = null,
    workspace,
    readonly = false,
    permissions = 'unrestricted',
    conversationId = null,
  }) {
    const effectiveReadonly = kind === 'ask' || Boolean(readonly);
    const permPreset =
      permissions !== 'restricted'
        ? 'danger-full-access'
        : effectiveReadonly
          ? 'read-only'
          : 'workspace-write';
    const patchFile = writeDshModelPatchFile({ workspace, model, effort });

    const args = [
      '--profile',
      'headless',
      ...(patchFile ? ['--patch', patchFile] : []),
      '--json',
      ...(kind !== 'ask' && conversationId ? ['--session-id', conversationId] : []),
      '--permission-mode',
      permPreset,
      '--approval-policy',
      'never',
      '-',
    ];
    return { args, stdinText: prompt, cwd: workspace };
  },

  parseForegroundOutput(options) {
    return replayForegroundNdjson({ ...options, adapter: dshAdapter, cleanStderr: cleanDshStderr });
  },

  createStreamSession({ onConversation, onActivity } = {}) {
    const tracker = createActivityTracker(onActivity);
    const toolNames = new Map();
    const session = createSessionCapturer(onConversation);
    const outcome = createStreamOutcome({
      target: 'dsh',
      displayName: 'DeepSeek Harness',
      tracker,
      defaultFailureMessage: 'DeepSeek Harness turn ended with error.',
    });
    const applyTextEvent = (event) => {
      const key = `${session.id || 'dsh'}:text`;
      if (typeof event.delta === 'string') {
        outcome.setCandidateReply(event.delta, { append: true });
        tracker.updateText({ key, text: event.delta, delta: true });
        return;
      }
      const full = extractDshTextPayload(event);
      if (full !== null) {
        outcome.setCandidateReply(full);
        tracker.updateText({ key, text: full, delta: false });
      }
    };

    return {
      warn: tracker.warn,
      snapshot: tracker.snapshot,
      writeStderr: outcome.noteStderr,
      acceptEvent(event) {
        tracker.touch();
        session.capture(event?.sessionId || event?.session_id || event?.session?.id);
        const type = event?.type;
        if (type === 'error') {
          outcome.markTerminalFailure(
            pickDshErrorText([event.message, event.error, event.error?.message], ''),
            'DeepSeek Harness stream error.'
          );
          return true;
        }
        if (TERMINAL_DSH_TYPES.has(type)) {
          applyDshTerminalEvent(event, { tracker, outcome, session });
          return true;
        }
        if (TEXT_DSH_TYPES.has(type)) {
          applyTextEvent(event);
          return false;
        }
        if (TOOL_CALL_DSH_TYPES.has(type)) projectDshToolCall(event, { tracker, toolNames });
        else if (TOOL_RESULT_DSH_TYPES.has(type))
          projectDshToolResult(event, { tracker, toolNames });
        return false;
      },
      finalize: outcome.finalize,
    };
  },
};
