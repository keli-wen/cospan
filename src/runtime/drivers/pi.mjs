import { createActivityTracker, excerpt } from '../observation.mjs';
import {
  createSessionCapturer,
  replayForegroundNdjson,
  resolveDriverModelAndEffort,
} from './shared.mjs';
import { createStreamOutcome } from './stream-outcome.mjs';

// Pi has no sandbox and no approval prompts, so the only enforceable read-only mode is a
// tool allowlist with no shell. MCP tools survive --tools, so --no-mcp is always passed.
const PI_READONLY_TOOLS = 'read,grep,find,ls';
const FILE_MUTATION_TOOL_RE = /^(?:write|edit)$/i;
// Pi session ids: alphanumeric plus "-", "_" and "." and they must start and end alphanumeric.
const PI_SESSION_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const PI_EFFORT_ALIASES = {
  none: { to: 'off' },
  ultra: {
    to: 'max',
    warn: 'cospan: pi has no "ultra" thinking level; using "max".\n',
  },
};

export function resolvePiModelAndEffort(options = {}) {
  return resolveDriverModelAndEffort({
    ...options,
    targetId: 'pi',
    defaultSendModel: 'inherit',
    defaultSendEffort: 'inherit',
    defaultAskEffort: 'inherit',
    aliases: PI_EFFORT_ALIASES,
  });
}

function assertPiFlagValue(label, value) {
  // Pi only accepts "--flag value"; a value starting with "-" would be parsed as another flag.
  if (typeof value !== 'string' || !value || value.startsWith('-')) {
    throw new Error(`invalid ${label} "${value}" for pi`);
  }
  return value;
}

function assistantText(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  return blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

function piFailureFor(message, retryError) {
  const reason = message.stopReason;
  const detail = message.errorMessage || retryError;
  if (reason === 'error') return detail || 'Pi turn failed.';
  if (reason === 'length') {
    return 'Pi stopped at the output length limit (stopReason=length); the reply is truncated.';
  }
  if (reason === 'aborted') return detail || 'Pi turn was aborted.';
  return `Pi turn ended without a final answer (stopReason=${reason ?? 'missing'}).`;
}

function projectPiToolStart(event, tracker) {
  const name = event.toolName || 'tool';
  const input = event.args;
  const path = input && typeof input === 'object' ? input.path || input.file_path : null;
  tracker.upsertActivity({
    key: event.toolCallId || `pi_tool_${name}`,
    tool: name,
    status: 'running',
    input,
    touchedFiles: FILE_MUTATION_TOOL_RE.test(name) && typeof path === 'string' ? [path] : [],
  });
}

function projectPiToolEnd(event, tracker) {
  tracker.upsertActivity({
    key: event.toolCallId || `pi_tool_${event.toolName || 'tool'}`,
    tool: event.toolName || 'tool',
    status: event.isError === true ? 'error' : 'done',
    ...(event.result !== undefined ? { output: event.result } : {}),
  });
}

export const piDriver = {
  id: 'pi',
  displayName: 'Pi coding agent',
  installHint:
    'Pi coding agent (`pi`) was not found. Install `@earendil-works/pi-coding-agent` ' +
    'and verify with `pi --version`.',

  humanResumeCommand(conversationId) {
    return conversationId ? `pi --session-id ${conversationId}` : null;
  },

  resolveConfig({ kind = 'send', model, effort, config } = {}) {
    return resolvePiModelAndEffort({ kind, model, effort, config });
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
    if (permissions === 'restricted' && !effectiveReadonly) {
      throw new Error(
        'pi has no sandbox, so --restricted is only supported together with --readonly ' +
          '(a tool allowlist without a shell).'
      );
    }
    // Prompt travels over stdin only: a positional prompt that starts with "@" or "-" is
    // parsed as a file include or an option.
    const args = ['--print', '--mode', 'json', '--no-approve', '--no-mcp'];
    if (effectiveReadonly) args.push('--tools', PI_READONLY_TOOLS);
    if (model) args.push('--model', assertPiFlagValue('--model', model));
    if (effort) args.push('--thinking', effort);
    if (kind === 'ask') {
      args.push('--no-session');
    } else if (conversationId) {
      if (!PI_SESSION_ID_RE.test(conversationId)) {
        throw new Error(`invalid pi session id "${conversationId}"`);
      }
      args.push('--session-id', conversationId);
    }
    return { args, stdinText: prompt, cwd: workspace };
  },

  parseForegroundOutput(options) {
    return replayForegroundNdjson({ ...options, driver: piDriver });
  },

  createStreamSession({ onConversation = () => {} } = {}) {
    const tracker = createActivityTracker();
    const session = createSessionCapturer(onConversation);
    const outcome = createStreamOutcome({
      target: 'pi',
      displayName: 'Pi',
      tracker,
      defaultFailureMessage: 'Pi turn failed.',
    });
    let lastAssistant = null;
    let retryError = null;

    // Provider and runtime failures exit 0, so the last assistant message is the only verdict.
    function settle(event) {
      if (event.aborted === true) {
        outcome.markTerminalFailure('Pi run was aborted.');
      } else if (!lastAssistant) {
        outcome.markTerminalFailure(retryError || 'Pi produced no assistant message.');
      } else if (lastAssistant.stopReason === 'stop') {
        const text = outcome.confirmCompletion({
          reply: lastAssistant.text,
          usage: lastAssistant.usage,
          conversationId: session.id,
        });
        tracker.updateText({ key: 'pi:final', text, status: 'done' });
      } else {
        outcome.markTerminalFailure(piFailureFor(lastAssistant, retryError));
      }
      return true;
    }

    const handlers = {
      session: (event) => session.capture(event.id),
      message_update: (event) => {
        const update = event.assistantMessageEvent;
        if (update?.type === 'text_delta' && typeof update.delta === 'string') {
          tracker.updateText({ key: 'pi:text', text: update.delta, delta: true });
        }
      },
      message_end: (event) => {
        if (event.message?.role !== 'assistant') return;
        const { stopReason, errorMessage, usage } = event.message;
        lastAssistant = {
          stopReason,
          errorMessage: typeof errorMessage === 'string' ? errorMessage : '',
          text: assistantText(event.message),
          usage: usage ?? null,
        };
      },
      tool_execution_start: (event) => projectPiToolStart(event, tracker),
      tool_execution_end: (event) => projectPiToolEnd(event, tracker),
      auto_retry_start: (event) => {
        const reason = excerpt(String(event.errorMessage ?? ''), 160).text;
        tracker.warn(`Pi retry ${event.attempt ?? '?'}/${event.maxAttempts ?? '?'}: ${reason}`);
      },
      auto_retry_end: (event) => {
        if (event.success === false && typeof event.finalError === 'string') {
          retryError = event.finalError;
        }
      },
      agent_settled: settle,
    };

    return {
      warn: tracker.warn,
      snapshot: tracker.snapshot,
      writeStderr: outcome.noteStderr,
      acceptEvent(event) {
        tracker.touch();
        // Installed extensions add their own event types; anything unknown is ignored.
        return handlers[event?.type]?.(event) ?? false;
      },
      finalize(exitOrCtx) {
        return outcome.finalize(exitOrCtx);
      },
    };
  },
};
