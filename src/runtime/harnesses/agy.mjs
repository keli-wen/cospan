import { StringDecoder } from 'node:string_decoder';
import { createActivityTracker, excerpt } from '../observation.mjs';
import { BUILTIN_CONFIG, loadEffectiveConfig } from '../targets/config.mjs';
import { createSessionCapturer, parseJsonStdout } from './shared.mjs';
import { assertForegroundExitOk, createStreamOutcome } from './stream-outcome.mjs';

const EFFORT_FAMILIES = new Set([
  'gemini-4-neon',
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
]);

const XHIGH_EFFORT_FAMILIES = new Set(['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen']);
const VERSIONED_EFFORT_FAMILY_RE = /^gemini-\d|^claude-(?:opus|sonnet|haiku)-/i;
const VERSIONED_GEMINI_FAMILY_RE = /^gemini-\d/i;
const EFFORT_SUFFIX_RE = /^(.*)-(low|medium|high|xhigh)$/i;
const SUPPORTED_FAMILY_EFFORTS = ['low', 'medium', 'high'];
const MAX_ERROR_LINE = 64 * 1024;
const MAX_ERRORS = 3;
const FINISHED_REASONS = new Set(['print_timeout', 'interrupted', 'error']);
const MAX_DENIED_SUMMARIES = 3;

export function isAgyEffortFamily(name) {
  if (typeof name !== 'string' || !name) return false;
  return EFFORT_FAMILIES.has(name.toLowerCase()) || VERSIONED_EFFORT_FAMILY_RE.test(name);
}

export function stripAgyEffortSuffix(model) {
  const raw = String(model || '').trim();
  const match = EFFORT_SUFFIX_RE.exec(raw);
  if (match && isAgyEffortFamily(match[1])) return match[1];
  return raw;
}

function allowsAgyXhigh(family) {
  const lower = family.toLowerCase();
  if (XHIGH_EFFORT_FAMILIES.has(lower)) return true;
  if (EFFORT_FAMILIES.has(lower)) return false;
  return VERSIONED_GEMINI_FAMILY_RE.test(family);
}

function normalizeEffortForFamily(effort, fallback = 'low', { allowXhigh = false } = {}) {
  if (!effort) return fallback;
  const e = String(effort).toLowerCase();
  if (SUPPORTED_FAMILY_EFFORTS.includes(e)) return e;
  if (allowXhigh) {
    if (e === 'xhigh') return 'xhigh';
    if (e === 'max') {
      process.stderr.write(
        'cospan: agy model family uses low|medium|high|xhigh suffixes; ' +
          `mapping --effort ${e} -> xhigh\n`
      );
      return 'xhigh';
    }
    throw new Error(`invalid --effort "${effort}" for agy (expected low|medium|high|xhigh)`);
  }
  if (e === 'xhigh' || e === 'max') {
    process.stderr.write(
      `cospan: agy model family uses low|medium|high suffixes; mapping --effort ${e} -> high\n`
    );
    return 'high';
  }
  throw new Error(`invalid --effort "${effort}" for agy (expected low|medium|high)`);
}

function formatFamilyWithEffort(family, effort, fallback) {
  const normalized = normalizeEffortForFamily(effort, fallback, {
    allowXhigh: allowsAgyXhigh(family),
  });
  return `${family}-${normalized}`;
}

function pickDefaultAgyBase(defaults, kind) {
  if (kind === 'ask') return defaults.askModel || defaults.model || 'gemini-helium-medium';
  return defaults.model || defaults.sendModel || 'gemini-helium-medium';
}

function resolveAgyFamilyAndEffort(mapped, effort, defaults) {
  const fallbackEffort = defaults.effort || 'medium';
  const suffixMatch = EFFORT_SUFFIX_RE.exec(mapped);
  if (suffixMatch) {
    const baseFamily = suffixMatch[1];
    if (!effort || !isAgyEffortFamily(baseFamily)) return mapped;
    return formatFamilyWithEffort(baseFamily, effort, suffixMatch[2].toLowerCase());
  }
  if (isAgyEffortFamily(mapped)) {
    return formatFamilyWithEffort(mapped, effort, fallbackEffort);
  }
  return mapped;
}

export function resolveAgyModel({ kind = 'send', model, effort, config } = {}) {
  const effective = config || loadEffectiveConfig().config;
  const defaults = { ...BUILTIN_CONFIG.defaults.agy, ...(effective?.defaults?.agy || {}) };
  const mappings = { ...BUILTIN_CONFIG.mappings.agy, ...(effective?.mappings?.agy || {}) };

  const rawModel = model || pickDefaultAgyBase(defaults, kind);
  const mapped = Object.hasOwn(mappings, rawModel) ? mappings[rawModel] : rawModel;
  return resolveAgyFamilyAndEffort(mapped, effort, defaults);
}

function sanitizeAgyErrorRecord(value, warn) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    warn('Malformed AGY_ERROR record; see original stderr.');
    return null;
  }
  const err = {};
  for (const field of ['status', 'code_kind', 'error_id']) {
    if (typeof value[field] === 'string' && value[field]) {
      const bounded = excerpt(value[field], 256);
      err[field] = bounded.text;
      if (bounded.truncated) warn('AGY_ERROR fields truncated; see original stderr.');
    }
  }
  if (Number.isSafeInteger(value.error_code)) err.error_code = value.error_code;
  if (typeof value.retryable === 'boolean') err.retryable = value.retryable;
  return Object.keys(err).length ? err : null;
}

export function createAgyErrorCollector() {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let dropping = false;
  const errors = [];
  const warnings = [];
  const warn = (msg) => {
    if (!warnings.includes(msg)) warnings.push(msg);
  };
  const parseLine = (text) => {
    const match = /^\s*AGY_ERROR:\s*(.*)$/.exec(text.trimEnd());
    if (!match) return;
    let parsed;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      warn('Malformed AGY_ERROR record; see original stderr.');
      return;
    }
    const err = sanitizeAgyErrorRecord(parsed, warn);
    if (!err) return;
    errors.push(err);
    if (errors.length > MAX_ERRORS) {
      errors.shift();
      warn('Older AGY_ERROR records omitted; see original stderr.');
    }
  };
  const consume = (text) => {
    for (const part of text.split(/(?<=\n)/)) {
      if (!dropping) {
        if (Buffer.byteLength(pending) + Buffer.byteLength(part) > MAX_ERROR_LINE) {
          pending = '';
          dropping = true;
        } else {
          pending += part;
        }
      }
      if (part.endsWith('\n')) {
        if (!dropping) parseLine(pending);
        pending = '';
        dropping = false;
      }
    }
  };
  return {
    write(chunk) {
      consume(typeof chunk === 'string' ? chunk : decoder.write(chunk));
    },
    end() {
      consume(decoder.end());
      if (!dropping && pending) parseLine(pending);
      pending = '';
    },
    snapshot() {
      return {
        ...(errors.length ? { errors: structuredClone(errors) } : {}),
        ...(warnings.length ? { warnings: [...warnings] } : {}),
      };
    },
  };
}

function formatAgyNativeResult(payload, diagnostic = {}, exitCode = null) {
  const out = { target: 'agy', ...diagnostic, exit_code: exitCode };
  const warnings = [...(diagnostic.warnings || [])];
  if (typeof payload?.status === 'string') out.status = excerpt(payload.status, 128).text;
  const finReason = payload?.finished_reason;
  if (typeof finReason === 'string' && finReason) {
    out.finished_reason = excerpt(finReason, 256).text;
    if (!FINISHED_REASONS.has(finReason))
      warnings.push('Unknown finished_reason; see original result.');
  }
  if (warnings.length) out.warnings = warnings;
  return out;
}

function mapStepState(rawState) {
  if (rawState === 'ACTIVE') return 'running';
  if (rawState === 'DONE') return 'done';
  return 'unknown';
}

function projectAgyToolStep(step, key, state, tracker) {
  const info = step.tool_info || {};
  const isError = Boolean(info.error || step.error || /ERROR|FAIL/.test(step.state || ''));
  const toolName = step.tool_name || info.name || 'unknown';
  const touched =
    /write_file|edit_file/i.test(toolName) && typeof info.parameters?.Path === 'string'
      ? [info.parameters.Path]
      : [];
  tracker.upsertActivity({
    key,
    stepIndex: step.step_index,
    tool: toolName,
    status: isError ? 'error' : state,
    input: info.parameters,
    output: info.error || step.error || info.output,
    touchedFiles: touched,
  });
}

// Report just the leading operation, never arguments or arbitrary tool names.
function commandLabel(line) {
  if (typeof line !== 'string') return null;
  const [command, arg, , subcommand] = line.trim().split(/\s+/, 4);
  if (/^(ls|rg|grep|find|cat|head|tail|wc|pwd|stat|which)$/.test(command)) return command;
  const verb = arg === '-C' ? subcommand : arg;
  if (command === 'git' && /^(status|rev-parse|diff|log|show|ls-files|grep)$/.test(verb)) {
    return 'git ' + verb;
  }
  return null;
}

function trackAgyDeniedStep(step, steps) {
  // One extra entry marks overflow. Fall back to just the terminal count in that case.
  if (steps.size > MAX_DENIED_SUMMARIES || !Number.isInteger(step?.step_index)) return;
  if (step.step_type !== 'tool' || step.tool_name !== 'run_command') return;
  const { parameters, error } = step.tool_info || {};
  steps.delete(step.step_index);
  if (
    step.state === 'ERROR' &&
    error?.type === 'TOOL_ERROR' &&
    typeof error.message === 'string' &&
    error.message.startsWith('permission check failed for command "') &&
    error.message.includes('": user denied permission to run command:')
  ) {
    steps.set(step.step_index, commandLabel(parameters?.CommandLine));
  }
}

function formatAgyDeniedWarning(denied, steps) {
  if (!Array.isArray(denied) || !denied.length) return null;
  const bash = denied.every((d) => d?.action === 'command' && d.display_name === 'Bash');
  const calls = denied.length === 1 ? 'call' : 'calls';
  const labels = [...steps.values()];
  const matched = bash && labels.length === denied.length && labels.length <= MAX_DENIED_SUMMARIES;
  const detail = matched && labels.every(Boolean) ? ` (${labels.join(', ')})` : '';
  return (
    `agy denied ${denied.length} ${bash ? 'Bash' : 'tool'} ${calls}${detail}. ` +
    'The response may be incomplete.'
  );
}

function projectAgyStepUpdate(step, conversationId, tracker) {
  if (!step || !Number.isInteger(step.step_index)) {
    tracker.warn('Unrecognized step retained in raw output.');
    return;
  }
  const key = `${conversationId || 'conv'}:${step.step_index}`;
  const state = mapStepState(step.state);
  if (step.step_type === 'tool') {
    projectAgyToolStep(step, key, state, tracker);
  } else if (step.step_type === 'agent_response') {
    tracker.updateText({
      key,
      stepIndex: step.step_index,
      text: step.text_delta || '',
      delta: true,
      status: state,
    });
  }
}

export const agyAdapter = {
  id: 'agy',
  // Serialize macOS launches until `init` so concurrent expired-token refreshes
  // do not collide in Keychain and evict Antigravity Desktop's shared session.
  startupGate: {
    isReady: (event) => event?.event === 'init',
  },

  humanResumeCommand(conversationId) {
    return conversationId ? `agy --conversation ${conversationId}` : null;
  },

  resolveConfig({ kind = 'send', model, effort, config } = {}) {
    return {
      model: resolveAgyModel({ kind, model, effort, config }),
      effort: effort || null,
    };
  },

  buildInvocation({
    kind = 'send',
    prompt,
    model,
    timeout,
    workspace,
    readonly = false,
    permissions = 'unrestricted',
    conversationId = null,
  }) {
    const format = kind === 'ask' ? 'json' : 'stream-json';
    const args = [
      '--model',
      model,
      '--output-format',
      format,
      '--print-timeout',
      timeout,
      '--add-dir',
      workspace,
    ];
    if (conversationId) args.push('--conversation', conversationId);
    if (kind === 'ask' || readonly) args.push('--mode', 'plan');
    args.push(permissions !== 'restricted' ? '--dangerously-skip-permissions' : '--sandbox');
    return { args, stdinText: prompt, cwd: workspace };
  },

  parseForegroundOutput({ stdout, stderr, exitCode, signal = null }) {
    const collector = createAgyErrorCollector();
    collector.write(stderr || '');
    collector.end();
    const parsed = parseJsonStdout(stdout, { unwrapLine: (obj) => obj.result || obj });
    const native = formatAgyNativeResult(parsed, collector.snapshot(), exitCode);
    if (signal) native.signal = signal;
    if (parsed?.status === 'ERROR' || parsed?.error) {
      throw Object.assign(new Error(parsed.error || `agy returned status ${parsed.status}`), {
        native,
      });
    }
    assertForegroundExitOk({ displayName: 'agy', exitCode, signal, stderr, native });
    if (!parsed || typeof parsed !== 'object') {
      throw Object.assign(
        new Error(`agy ask did not return parseable JSON (exit ${exitCode}): ${stderr || stdout}`),
        { native }
      );
    }
    return {
      response: typeof parsed.response === 'string' ? parsed.response : '',
      conversationId: parsed.conversation_id || null,
      usage: parsed.stats || parsed.usage || null,
      native,
    };
  },

  createStreamSession({ onConversation = () => {}, onActivity } = {}) {
    const tracker = createActivityTracker(onActivity);
    const errorCollector = createAgyErrorCollector();
    const session = createSessionCapturer(onConversation);
    const outcome = createStreamOutcome({ target: 'agy', displayName: 'agy', tracker });
    const deniedSteps = new Map();
    let resultPayload = null;

    return {
      warn: tracker.warn,
      snapshot: tracker.snapshot,
      writeStderr(chunk) {
        errorCollector.write(chunk);
        outcome.noteStderr(chunk);
      },
      acceptEvent(event) {
        tracker.touch();
        const body = event?.[event.event] || event;
        session.capture(body?.conversation_id);
        if (event.event === 'init') return false;
        if (event.event === 'result' && event.result && typeof event.result === 'object') {
          resultPayload = event.result;
          if (resultPayload.status === 'ERROR' || resultPayload.error) {
            outcome.markTerminalFailure(
              resultPayload.error,
              `agy returned status ${resultPayload.status}`
            );
          } else {
            outcome.confirmCompletion({
              reply: resultPayload.response,
              usage: resultPayload.stats || resultPayload.usage,
              conversationId: session.id,
            });
          }
          return true;
        }
        if (event.event !== 'step_update') {
          tracker.warn('Unknown event retained in raw output.');
          return false;
        }
        const step = event.step_update;
        trackAgyDeniedStep(step, deniedSteps);
        if (step?.step_type === 'agent_response') {
          outcome.setCandidateReply(step.text_delta, { append: true });
        }
        projectAgyStepUpdate(step, session.id, tracker);
        return false;
      },
      finalize(exitOrCtx) {
        errorCollector.end();
        const exitCode = typeof exitOrCtx === 'number' ? exitOrCtx : exitOrCtx?.exitCode;
        const metadata = formatAgyNativeResult(resultPayload, errorCollector.snapshot(), exitCode);
        const result = outcome.finalize(exitOrCtx, metadata);
        if (result.ok) {
          const warning = formatAgyDeniedWarning(resultPayload?.denied_actions, deniedSteps);
          if (warning) result.payload.warning = warning;
        }
        return result;
      },
    };
  },
};
