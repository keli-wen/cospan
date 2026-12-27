import { BUILTIN_CONFIG, loadEffectiveConfig, TARGET_EFFORTS } from '../targets/config.mjs';
import { createParser } from '../observation.mjs';

const TARGET_EFFORT_DEFAULTS = Object.fromEntries(
  Object.entries(TARGET_EFFORTS).map(([id, { values }]) => [
    id,
    { validEfforts: new Set(values), expectedLabel: values.join('|') },
  ])
);

export function normalizeHarnessEffort(
  effort,
  fallback,
  { targetId, validEfforts, aliases = {}, expectedLabel }
) {
  const raw = String(effort ?? '').trim() || String(fallback ?? '').trim();
  const normalized = raw.toLowerCase();
  if (!normalized || normalized === 'inherit') return null;
  if (!validEfforts || validEfforts.size === 0) {
    throw new Error(`--effort "${raw}" is not supported for ${targetId}`);
  }
  if (validEfforts.has(normalized)) return normalized;
  if (Object.hasOwn(aliases, normalized)) {
    const { to, warn } = aliases[normalized];
    if (warn) process.stderr.write(warn);
    return to;
  }
  throw new Error(`invalid --effort "${raw}" for ${targetId} (expected ${expectedLabel})`);
}

function resolveRawTargetModel(model, kind, defaults, defaultSendModel) {
  const sendModel = defaults.model || defaults.sendModel || defaultSendModel;
  return model || (kind === 'ask' && defaults.askModel) || sendModel;
}

export function resolveHarnessModelAndEffort({
  targetId,
  kind = 'send',
  model,
  effort,
  config,
  defaultSendModel = 'inherit',
  defaultSendEffort = 'inherit',
  defaultAskEffort = 'inherit',
  transformModel,
  ...effortOptions
}) {
  const effective = config || loadEffectiveConfig().config;
  const defaults = { ...BUILTIN_CONFIG.defaults[targetId], ...effective?.defaults?.[targetId] };
  const mappings = { ...BUILTIN_CONFIG.mappings[targetId], ...effective?.mappings?.[targetId] };
  const rawModel = resolveRawTargetModel(model, kind, defaults, defaultSendModel);
  const mapped = Object.hasOwn(mappings, rawModel) ? mappings[rawModel] : rawModel;
  const mappedModel = rawModel === 'inherit' ? null : mapped;
  const defaultEffort =
    kind === 'ask'
      ? defaults.askEffort || defaultAskEffort
      : defaults.effort || defaults.sendEffort || defaultSendEffort;
  return {
    model: transformModel ? transformModel(mappedModel, defaults) : mappedModel,
    effort: normalizeHarnessEffort(effort, defaultEffort, {
      ...TARGET_EFFORT_DEFAULTS[targetId],
      targetId,
      ...effortOptions,
    }),
  };
}

export function parseJsonStdout(stdout, { selectArray = null, unwrapLine = null } = {}) {
  const trimmed = (stdout || '').trim();
  if (!trimmed) return null;
  try {
    const obj = JSON.parse(trimmed);
    if (Array.isArray(obj)) return selectArray ? selectArray(obj) : null;
    return obj && typeof obj === 'object' ? obj : null;
  } catch {}
  for (const line of trimmed.split('\n').reverse()) {
    try {
      const obj = JSON.parse(line);
      if (Array.isArray(obj) && selectArray) return selectArray(obj);
      if (obj && typeof obj === 'object' && !Array.isArray(obj))
        return unwrapLine ? unwrapLine(obj) : obj;
    } catch {}
  }
  return null;
}

export function replayForegroundNdjson({
  adapter,
  stdout,
  stderr,
  exitCode,
  signal = null,
  cleanStderr = null,
}) {
  const detail = cleanStderr ? cleanStderr(stderr) : stderr;
  const session = adapter.createStreamSession();
  const parser = createParser(session.acceptEvent, session.warn);
  parser.write(Buffer.from(stdout || '', 'utf8'));
  parser.end();
  session.writeStderr(detail);
  const { payload, streamFailure, native } = session.finalize({ exitCode, signal });
  if (!payload) {
    const message =
      streamFailure ||
      `${adapter.id} ask did not return a completed turn (exit ${exitCode}): ${detail || stdout}`;
    throw Object.assign(new Error(message), { native });
  }
  return {
    response: payload.response,
    conversationId: payload.conversation_id,
    usage: payload.usage,
    native,
  };
}

export function createSessionCapturer(onConversation = () => {}) {
  let id = null;
  return {
    get id() {
      return id;
    },
    capture(candidate) {
      if (typeof candidate !== 'string' || !candidate || candidate.length > 256 || candidate === id)
        return;
      id = candidate;
      onConversation(id);
    },
  };
}
