import { createActivityTracker, excerpt } from '../observation.mjs';
import { BUILTIN_CONFIG, loadEffectiveConfig } from '../targets.mjs';

// Cursor Agent CLI has no model aliases ("use full model IDs") and exposes no
// reasoning-effort flag. `inherit`/`auto`/`default` mean "keep the account default",
// i.e. omit `--model` entirely instead of synthesizing a versioned ID.
const INHERIT_MODEL_INPUTS = new Set(['inherit', 'auto', 'default']);

function pickCursorBaseDefaults(defaults, kind) {
  const sendModel = defaults.model || defaults.sendModel || 'inherit';
  if (kind === 'ask') {
    return { defaultModel: defaults.askModel || sendModel };
  }
  return { defaultModel: sendModel };
}

export function resolveCursorModelAndEffort({ kind = 'send', model, config } = {}) {
  const effective = config || loadEffectiveConfig().config;
  const defaults = { ...BUILTIN_CONFIG.defaults.cursor, ...(effective?.defaults?.cursor || {}) };
  const mappings = { ...BUILTIN_CONFIG.mappings.cursor, ...(effective?.mappings?.cursor || {}) };
  const { defaultModel } = pickCursorBaseDefaults(defaults, kind);
  const rawModel = model || defaultModel;
  const resolvedModel = INHERIT_MODEL_INPUTS.has(String(rawModel).toLowerCase())
    ? null
    : Object.hasOwn(mappings, rawModel)
      ? mappings[rawModel]
      : rawModel;
  // Deliberately always null: upstream has no --effort flag, and passing one would
  // make every cospan --effort override fail on an unknown option.
  return { model: resolvedModel, effort: null };
}

function buildCursorPermissionFlags({ readonly, permissions }) {
  const restricted = permissions === 'restricted';
  if (readonly) {
    // Plain `-p` can already write workspace files, and `--force` only auto-approves
    // (it is NOT a read-only boundary). `--mode ask` is the only true read-only switch.
    return restricted ? ['--mode', 'ask', '--sandbox', 'enabled'] : ['--mode', 'ask'];
  }
  // Headless runs cannot stop for approval, so writable delegations need --force;
  // `restricted` adds the OS-level sandbox on top of that.
  return restricted ? ['--force', '--sandbox', 'enabled'] : ['--force'];
}

function parseCursorJsonStdout(stdout) {
  const trimmed = (stdout || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return [...parsed].reverse().find((item) => item?.type === 'result') || parsed.at(-1) || null;
    }
    return parsed;
  } catch {}
  for (const line of trimmed.split('\n').reverse()) {
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') return obj;
    } catch {}
  }
  return null;
}

function extractCursorErrorMessage(obj, fallback = 'Cursor Agent execution failed.') {
  if (!obj || typeof obj !== 'object') return fallback;
  const candidates = [
    typeof obj.result === 'string' ? obj.result.trim() : '',
    typeof obj.error === 'string' ? obj.error : '',
    typeof obj.error?.message === 'string' ? obj.error.message : '',
    typeof obj.message === 'string' ? obj.message : '',
  ];
  return candidates.find(Boolean) || fallback;
}

function isCursorErrorResult(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.is_error === true || Boolean(obj.error)) return true;
  return typeof obj.subtype === 'string' && obj.subtype.startsWith('error');
}

function formatCursorNative(resultEvent, exitCode, streamError) {
  return {
    target: 'cursor',
    exit_code: exitCode,
    ...(typeof resultEvent?.subtype === 'string'
      ? { subtype: excerpt(resultEvent.subtype, 128).text }
      : {}),
    ...(typeof resultEvent?.duration_ms === 'number'
      ? { duration_ms: resultEvent.duration_ms }
      : {}),
    ...(typeof resultEvent?.duration_api_ms === 'number'
      ? { duration_api_ms: resultEvent.duration_api_ms }
      : {}),
    ...(streamError ? { stream_error: excerpt(streamError, 512).text } : {}),
  };
}

function extractCursorToolKey(toolCall) {
  if (!toolCall || typeof toolCall !== 'object') return null;
  return Object.keys(toolCall).find((key) => /ToolCall$/i.test(key)) || null;
}

function extractCursorToolPayload(toolCall) {
  const key = extractCursorToolKey(toolCall);
  const payload = key ? toolCall[key] : null;
  return payload && typeof payload === 'object' ? payload : {};
}

function normalizeCursorToolName(toolCall) {
  const key = extractCursorToolKey(toolCall);
  if (!key) return 'tool';
  const stem = key.replace(/ToolCall$/i, '').toLowerCase();
  const aliases = {
    read: 'read_file',
    write: 'write_file',
    edit: 'edit_file',
    delete: 'delete',
    shell: 'shell',
    glob: 'glob',
    grep: 'grep',
  };
  return aliases[stem] || stem || 'tool';
}

function extractCursorTouchedFiles(payload) {
  const args = payload?.args;
  if (!args || typeof args !== 'object') return [];
  const candidate = args.path || args.filePath || args.file_path || args.file;
  return typeof candidate === 'string' && candidate ? [candidate] : [];
}

function projectCursorAssistant(event, state) {
  const blocks = event?.message?.content;
  if (!Array.isArray(blocks)) return;
  for (const block of blocks) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue;
    state.accumulatedText += block.text;
    state.tracker.updateText({
      key: `${state.sessionId || 'cursor'}:text`,
      text: block.text,
      delta: true,
    });
  }
}

function projectCursorToolCall(event, state) {
  const started = event?.subtype === 'started';
  const payload = extractCursorToolPayload(event?.tool_call);
  const result = payload?.result;
  const failed =
    result && typeof result === 'object' ? Boolean(result.error || result.failure) : false;
  state.tracker.upsertActivity({
    key: event?.call_id || `cursor-tool-${++state.toolSeq}`,
    tool: normalizeCursorToolName(event?.tool_call),
    status: started ? 'running' : failed ? 'error' : 'done',
    input: started ? payload?.args : undefined,
    output: started ? undefined : result,
    touchedFiles: extractCursorTouchedFiles(payload),
  });
}

function finalizeCursorStream(state, exitCode) {
  const native = formatCursorNative(state.resultEvent, exitCode, state.streamError);
  if (state.streamError) return { payload: null, streamFailure: state.streamError, native };
  const nonZero = exitCode !== null && exitCode !== undefined && exitCode !== 0;
  const stderrDetail = state.stderr.trim();
  if (!state.resultEvent) {
    if (!nonZero) return { payload: null, streamFailure: null, native };
    const msg = stderrDetail
      ? `Cursor Agent exited with code ${exitCode}: ${excerpt(stderrDetail, 512).text}`
      : `Cursor Agent exited with code ${exitCode} before emitting a result event.`;
    return {
      payload: null,
      streamFailure: msg,
      native: formatCursorNative(null, exitCode, msg),
    };
  }
  if (nonZero) {
    const msg = stderrDetail
      ? `Cursor Agent exited with code ${exitCode} after result event: ` +
        `${excerpt(stderrDetail, 512).text}`
      : `Cursor Agent exited with code ${exitCode} after result event.`;
    return {
      payload: null,
      streamFailure: msg,
      native: formatCursorNative(state.resultEvent, exitCode, msg),
    };
  }
  return {
    payload: {
      response: state.finalResponse ?? state.accumulatedText,
      conversation_id: state.resultEvent?.session_id || state.sessionId,
      usage: state.resultEvent?.usage || null,
    },
    streamFailure: null,
    native,
  };
}

export const cursorDriver = {
  id: 'cursor',
  displayName: 'Cursor Agent CLI',
  installHint:
    'Cursor Agent CLI (`agent` / `cursor-agent`) was not found. Install from ' +
    'https://cursor.com/docs/cli/installation and verify with `agent --version`.',

  humanResumeCommand(conversationId) {
    return conversationId ? `agent --resume ${conversationId}` : null;
  },

  resolveConfig({ kind = 'send', model, config } = {}) {
    return resolveCursorModelAndEffort({ kind, model, config });
  },

  buildInvocation({
    kind = 'send',
    prompt,
    model,
    _effort = null,
    workspace,
    readonly = false,
    permissions = 'unrestricted',
    conversationId = null,
  }) {
    const effectiveReadonly = kind === 'ask' || Boolean(readonly);
    const format = kind === 'ask' ? 'json' : 'stream-json';
    const resumeFlags = kind !== 'ask' && conversationId ? ['--resume', conversationId] : [];
    const permFlags = buildCursorPermissionFlags({ readonly: effectiveReadonly, permissions });
    const modelFlags = model ? ['--model', model] : [];
    // `_effort` is intentionally ignored: Cursor Agent CLI has no such flag.
    // Prompt travels over stdin (`cat prompt | agent -p ...`), matching the other drivers.
    const args = [
      '-p',
      '--output-format',
      format,
      '--workspace',
      workspace,
      ...resumeFlags,
      ...permFlags,
      ...modelFlags,
    ];
    return { args, stdinText: prompt, cwd: workspace };
  },

  parseForegroundOutput({ stdout, stderr, exitCode }) {
    const parsed = parseCursorJsonStdout(stdout);
    if (!parsed || typeof parsed !== 'object') {
      const detail = (stderr || stdout || '').trim();
      throw Object.assign(
        new Error(`cursor ask did not return parseable JSON (exit ${exitCode}): ${detail}`),
        { native: formatCursorNative(null, exitCode, null) }
      );
    }
    if (isCursorErrorResult(parsed) || exitCode !== 0) {
      const msg = extractCursorErrorMessage(
        parsed,
        (stderr || '').trim() || `cursor ask exited with code ${exitCode}`
      );
      throw Object.assign(new Error(msg), { native: formatCursorNative(parsed, exitCode, msg) });
    }
    return {
      response: typeof parsed.result === 'string' ? parsed.result : '',
      conversationId: parsed.session_id || null,
      usage: parsed.usage || null,
      native: formatCursorNative(parsed, exitCode, null),
    };
  },

  createStreamSession({ onConversation = () => {} } = {}) {
    const tracker = createActivityTracker();
    const state = {
      tracker,
      toolSeq: 0,
      sessionId: null,
      accumulatedText: '',
      finalResponse: null,
      resultEvent: null,
      streamError: null,
      stderr: '',
    };

    const captureSession = (candidate) => {
      if (
        typeof candidate === 'string' &&
        candidate &&
        candidate.length <= 256 &&
        candidate !== state.sessionId
      ) {
        state.sessionId = candidate;
        onConversation(candidate);
      }
    };

    return {
      warn: tracker.warn,
      snapshot: tracker.snapshot,
      writeStderr(chunk) {
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
        state.stderr = excerpt(state.stderr + text, 4096, true).text;
      },
      acceptEvent(event) {
        tracker.touch();
        captureSession(event?.session_id);
        const type = event?.type;
        if (type === 'assistant') projectCursorAssistant(event, state);
        else if (type === 'tool_call') projectCursorToolCall(event, state);
        else if (type === 'result') {
          state.resultEvent = event;
          if (isCursorErrorResult(event)) {
            state.streamError = extractCursorErrorMessage(event, 'Cursor stream error.');
          } else if (typeof event.result === 'string') {
            state.finalResponse = event.result;
            tracker.updateText({
              key: `${state.sessionId || 'cursor'}:final`,
              text: event.result,
              status: 'done',
            });
          }
          return true;
        } else if (type === 'error') {
          state.streamError ||= extractCursorErrorMessage(event, 'Cursor stream error.');
          return true;
        }
        return false;
      },
      finalize(exitCode) {
        return finalizeCursorStream(state, exitCode);
      },
    };
  },
};
