import { createActivityTracker, excerpt } from '../observation.mjs';
import { TARGET_EFFORTS } from '../targets/config.mjs';
import {
  createSessionCapturer,
  normalizeHarnessEffort,
  replayForegroundNdjson,
  resolveHarnessModelAndEffort,
} from './shared.mjs';
import { createStreamOutcome } from './stream-outcome.mjs';

const READONLY_TRUST_TOOLS = 'read_file,grep_search';
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;
const MUTATION_KINDS = new Set(['edit', 'delete', 'move']);
const MUTATION_TOOL_RE =
  /^(?:fs_write|write|write_file|edit|edit_file|str_replace|strreplace|search_replace|multiedit|patch|delete|remove_file)$/i;
const ERROR_TOOL_RE = /^(?:failed|error|cancelled|canceled|denied|rejected)$/i;

const isObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const isSafeSessionId = (v) => typeof v === 'string' && SAFE_SESSION_ID_RE.test(v);
const firstText = (...vals) => vals.find((v) => typeof v === 'string' && v.trim())?.trim() || null;
const hasControlChar = (s) =>
  Array.from(s).some((ch) => ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7f);

function assertSafeModel(value) {
  if (value == null) return null;
  const raw = String(value);
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('-') || hasControlChar(raw)) {
    throw new Error(`invalid --model "${trimmed}": cannot start with "-" or contain control chars`);
  }
  return trimmed;
}

function assertSafeSessionId(value) {
  if (value == null) return null;
  if (!isSafeSessionId(value)) {
    throw new Error(`invalid --resume-id "${String(value)}": expected safe session ID`);
  }
  return value;
}

export function resolveKiroModelAndEffort(options = {}) {
  const resolved = resolveHarnessModelAndEffort({ ...options, targetId: 'kiro' });
  return { model: assertSafeModel(resolved.model), effort: resolved.effort };
}

function extractErrorMessage(data, fallback) {
  if (!isObj(data)) return fallback;
  return firstText(data.message, data.error?.message, data.error, data.reason) || fallback;
}

function touchedFilesFor(name, input, kind, locations) {
  if (!MUTATION_KINDS.has(String(kind || '').toLowerCase()) && !MUTATION_TOOL_RE.test(name || '')) {
    return [];
  }
  const p =
    isObj(input) && firstText(input.path, input.file_path, input.filePath, input.target_file);
  const locs = Array.isArray(locations)
    ? locations.map((loc) => loc?.path).filter((x) => typeof x === 'string' && x)
    : [];
  return [...new Set([...(p ? [p] : []), ...locs])];
}

function resolveToolStatus(update) {
  const raw = String(update?.status || '');
  if (ERROR_TOOL_RE.test(raw) || update?.isError === true || Boolean(update?.error)) return 'error';
  return /^(?:completed|done)$/i.test(raw) ? 'done' : 'running';
}

function projectTool(update, state, isUpdate) {
  const id = update.toolCallId || update.id || (isUpdate ? 'tool_result' : `kiro_${++state.seq}`);
  const savedName = isUpdate ? state.toolNames.get(id) : null;
  const name =
    firstText(update.toolName, update.name, update.tool, savedName, update.title) || 'tool';
  const kind = update.kind || (isUpdate ? state.toolKinds.get(id) : null);
  const input = isUpdate ? undefined : (update.rawInput ?? update.input ?? update.arguments);
  const output = isUpdate ? (update.rawOutput ?? update.error ?? update.output) : undefined;
  if (!isUpdate) {
    state.toolNames.set(id, name);
    if (update.kind) state.toolKinds.set(id, update.kind);
  }
  const touchedFiles = touchedFilesFor(name, input, kind, update.locations);
  state.tracker.upsertActivity({
    key: id,
    tool: name,
    status: resolveToolStatus(update),
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(touchedFiles.length ? { touchedFiles } : {}),
  });
}

function applySessionUpdate(data, state) {
  const update = isObj(data?.update) ? data.update : null;
  if (!update) return;
  const kind = update.sessionUpdate;
  if (kind === 'agent_message_chunk') {
    if (update.content?.type !== 'text' || typeof update.content.text !== 'string') {
      state.chunksIntact = false;
      return;
    }
    const { text } = update.content;
    if (!text) return;
    state.chunks += text;
    state.tracker.updateText({ key: `${state.session.id || 'kiro'}:text`, text, delta: true });
  } else if (kind === 'tool_call' || kind === 'tool_call_update') {
    projectTool(update, state, kind === 'tool_call_update');
  }
}

function resolveFinishedReply(data, state) {
  if (data.finalTextTruncated !== undefined && typeof data.finalTextTruncated !== 'boolean') {
    return { error: 'Kiro CLI runFinished has malformed finalTextTruncated field.' };
  }
  const finalText = typeof data.finalText === 'string' ? data.finalText : '';
  if (data.finalTextTruncated === true) {
    const validRecovery =
      state.chunksIntact &&
      finalText.trim().length > 0 &&
      state.chunks.length > finalText.length &&
      state.chunks.startsWith(finalText);
    return validRecovery
      ? { reply: state.chunks }
      : { error: 'Kiro CLI finalText was truncated and cannot be safely recovered from chunks.' };
  }
  return finalText.trim()
    ? { reply: finalText }
    : { error: 'Kiro CLI runFinished is missing a non-empty finalText.' };
}

function applyRunFinished(data, state) {
  const fail = (msg) => {
    state.outcome.markTerminalFailure(msg, msg, { override: true });
    return true;
  };
  if (!isObj(data)) return fail('Kiro CLI emitted malformed runFinished event.');
  if (typeof data.stopReason === 'string' && data.stopReason) state.stopReason = data.stopReason;
  if (data.status !== 'success') {
    return fail(extractErrorMessage(data, `Kiro CLI run ended with status "${data.status}".`));
  }
  if (data.stopReason !== 'end_turn') {
    return fail(extractErrorMessage(data, `Kiro CLI stopped with stopReason=${data.stopReason}.`));
  }
  const { reply, error } = resolveFinishedReply(data, state);
  if (error) return fail(error);
  const confirmed = state.outcome.confirmCompletion({ reply, conversationId: state.session.id });
  if (confirmed !== undefined) {
    state.tracker.updateText({
      key: `${state.session.id || 'kiro'}:final`,
      text: confirmed,
      status: 'done',
    });
  }
  return true;
}

export const kiroAdapter = {
  id: 'kiro',
  humanResumeCommand: (id) => (isSafeSessionId(id) ? `kiro-cli chat --resume-id ${id}` : null),
  resolveConfig: (opts = {}) => resolveKiroModelAndEffort(opts),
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
    const efforts = TARGET_EFFORTS.kiro?.values || [];
    const safeModel = assertSafeModel(model);
    const safeEffort = normalizeHarnessEffort(effort, '', {
      targetId: 'kiro',
      validEfforts: new Set(efforts),
      expectedLabel: efforts.join('|'),
    });
    const safeResumeId = kind !== 'ask' ? assertSafeSessionId(conversationId) : null;
    const isReadonly = kind === 'ask' || Boolean(readonly);
    const args = [
      'chat',
      '--v3',
      '--no-interactive',
      '--output-format',
      'stream-json',
      ...(permissions === 'restricted' ? ['--sandbox'] : []),
      ...(isReadonly
        ? ['--workspace-trust=untrusted', `--trust-tools=${READONLY_TRUST_TOOLS}`]
        : []),
      ...(safeResumeId ? ['--resume-id', safeResumeId] : []),
      ...(safeModel ? ['--model', safeModel] : []),
      ...(safeEffort ? ['--effort', safeEffort] : []),
    ];
    return { args, stdinText: prompt, cwd: workspace };
  },
  parseForegroundOutput: (opts) => replayForegroundNdjson({ ...opts, adapter: kiroAdapter }),
  createStreamSession({ onConversation = () => {}, onActivity } = {}) {
    const tracker = createActivityTracker(onActivity);
    const state = {
      tracker,
      toolNames: new Map(),
      toolKinds: new Map(),
      seq: 0,
      chunks: '',
      chunksIntact: true,
      stopReason: null,
      session: createSessionCapturer(onConversation),
      outcome: createStreamOutcome({ target: 'kiro', displayName: 'Kiro CLI', tracker }),
    };
    return {
      warn(msg) {
        state.chunksIntact = false;
        tracker.warn(msg);
      },
      snapshot: tracker.snapshot,
      writeStderr: state.outcome.noteStderr,
      acceptEvent(event) {
        tracker.touch();
        const data = isObj(event?.data) ? event.data : null;
        if (isSafeSessionId(data?.sessionId)) state.session.capture(data.sessionId);
        if (event?.type === 'sessionUpdate') {
          applySessionUpdate(data, state);
          return false;
        }
        if (event?.type === 'runFinished') return applyRunFinished(data, state);
        if (event?.type === 'runError' || event?.type === 'runInterrupted') {
          const interrupted = event.type === 'runInterrupted';
          state.stopReason = interrupted ? 'interrupted' : 'error';
          const fallback = interrupted ? 'Kiro CLI run was interrupted.' : 'Kiro CLI failed.';
          state.outcome.markTerminalFailure(extractErrorMessage(data, fallback), fallback, {
            override: true,
          });
          return true;
        }
        return false;
      },
      finalize(exitOrCtx) {
        const extra = state.stopReason ? { stop_reason: excerpt(state.stopReason, 128).text } : {};
        return state.outcome.finalize(exitOrCtx, extra);
      },
    };
  },
};
