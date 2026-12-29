import { createActivityTracker, excerpt } from '../observation.mjs';
import {
  createSessionCapturer,
  replayForegroundNdjson,
  resolveHarnessModelAndEffort,
} from './shared.mjs';
import { createStreamOutcome } from './stream-outcome.mjs';

const READONLY_TOOLS = 'read,grep,find,ls';
const FILE_MUTATION_TOOLS = new Set(['edit', 'write']);
const SESSION_ID = /^[a-z0-9][a-z0-9_-]{0,255}$/i;

const isSessionId = (id) => typeof id === 'string' && SESSION_ID.test(id);
const textBlocks = (content) =>
  Array.isArray(content)
    ? content
        .filter((block) => block?.type === 'text' && typeof block.text === 'string')
        .map(({ text }) => text)
        .join('\n')
    : '';

function errorText(...values) {
  return values.find((value) => typeof value === 'string' && value.trim())?.trim();
}

function assertModel(model) {
  if (model == null) return null;
  const trimmed = typeof model === 'string' ? model.trim() : '';
  if (!trimmed || trimmed.startsWith('-')) {
    throw new Error('invalid --model for pi (expected a Pi model pattern or ID)');
  }
  if (Array.from(model).some((char) => char.codePointAt(0) < 32 || char.codePointAt(0) === 127)) {
    throw new Error('invalid --model for pi (control character in model ID)');
  }
  return trimmed;
}

function projectTool(event, tracker) {
  const { toolCallId, toolName: tool, args, result, isError } = event;
  const key = toolCallId || tool || 'tool';
  if (event.type === 'tool_execution_start') {
    const touchedFiles = FILE_MUTATION_TOOLS.has(tool) ? [args?.path] : [];
    tracker.upsertActivity({ key, tool, status: 'running', input: args, touchedFiles });
  } else {
    tracker.upsertActivity({
      key,
      tool,
      status: isError ? 'error' : 'done',
      output: textBlocks(result?.content),
    });
  }
}

function finishCompaction(event, state) {
  const detail =
    errorText(event.errorMessage) ?? (event.aborted === true ? 'Pi compaction was aborted.' : null);
  if (detail) {
    const { assistant } = state;
    // Even overflow compaction can run after a complete reply.
    const completedReply =
      event.willRetry !== true &&
      assistant?.stopReason === 'stop' &&
      !errorText(assistant.errorMessage) &&
      textBlocks(assistant.content).trim();
    if (completedReply && state.settled) state.tracker.warn(detail);
    else state.outcome.recordDiagnostic(detail);
    if (!completedReply) state.compactionError = detail;
  }
  if (event.willRetry === true) resetTurn(state);
}

function resetTurn(state) {
  state.messageIndex++;
  state.assistant = null;
  state.settled = false;
  state.compactionError = null;
  state.outcome.resetCompletion();
}

function captureAssistant(message, state) {
  if (message?.role !== 'assistant') return;
  state.assistant = message;
  state.tracker.updateText({
    key: state.messageIndex,
    text: textBlocks(message.content),
    status: 'done',
  });
}

function settle(event, state) {
  const { assistant, compactionError, outcome, session } = state;
  state.settled = true;
  const reply = textBlocks(assistant?.content);
  const stopReason = assistant?.stopReason;
  const failure =
    compactionError ||
    (event.aborted === true && 'Pi execution was aborted.') ||
    errorText(assistant?.errorMessage) ||
    (assistant && stopReason !== 'stop' && `Pi turn ended with stop reason "${stopReason}".`);
  if (failure) outcome.markTerminalFailure(failure);
  else if (reply.trim())
    outcome.confirmCompletion({ reply, usage: assistant.usage, conversationId: session.id });
  else if (assistant)
    outcome.markTerminalFailure('Pi settled without a non-empty assistant reply.');
  return true;
}

function applyEvent(event, state) {
  const { outcome, tracker } = state;
  switch (event?.type) {
    case 'agent_start':
    case 'turn_start':
      resetTurn(state);
      break;
    case 'message_start':
      if (['user', 'assistant'].includes(event.message?.role)) resetTurn(state);
      break;
    case 'message_update': {
      const update = event.assistantMessageEvent;
      if (update?.type === 'text_delta') {
        tracker.updateText({ key: state.messageIndex, text: update.delta, delta: true });
      }
      break;
    }
    case 'message_end':
    case 'turn_end':
      captureAssistant(event.message, state);
      break;
    case 'tool_execution_start':
    case 'tool_execution_end':
      projectTool(event, tracker);
      break;
    case 'compaction_end':
      finishCompaction(event, state);
      break;
    case 'error':
      outcome.markTerminalFailure(
        errorText(event.error, event.error?.message, event.message, event.errorMessage),
        'Pi stream error.'
      );
      return true;
    // agent_end can precede retries, compaction, or queued work. Its message list is not a
    // source for the current reply: only message_end/turn_end within the current turn are.
    case 'agent_settled':
      return settle(event, state);
  }
  return false;
}

function createPiStreamSession({ onConversation, onActivity } = {}) {
  const tracker = createActivityTracker(onActivity);
  const session = createSessionCapturer(onConversation);
  const outcome = createStreamOutcome({ target: 'pi', displayName: 'Pi', tracker });
  let pendingSessionId = null;
  const state = {
    tracker,
    session,
    outcome,
    messageIndex: 0,
    assistant: null,
    settled: false,
    compactionError: null,
  };
  return {
    warn: tracker.warn,
    snapshot: tracker.snapshot,
    writeStderr: outcome.noteStderr,
    acceptEvent(event) {
      tracker.touch();
      // Pi 1.12 emits message_end before appending. A normal assistant starts after
      // the prompt append, and turn_end follows the assistant append. A failed
      // append can itself emit synthetic assistant events.
      if (event?.type === 'session' && isSessionId(event.id)) pendingSessionId = event.id;
      const message = event?.message;
      if (
        (event?.type === 'message_start' || event?.type === 'turn_end') &&
        message?.role === 'assistant' &&
        message.stopReason !== 'error' &&
        message.stopReason !== 'aborted' &&
        !errorText(message.errorMessage)
      ) {
        session.capture(pendingSessionId);
      }
      return applyEvent(event, state);
    },
    finalize(exitOrCtx) {
      const stopReason = state.assistant?.stopReason;
      const extra =
        typeof stopReason === 'string' ? { stop_reason: excerpt(stopReason, 128).text } : {};
      return outcome.finalize(exitOrCtx, extra);
    },
  };
}

export const piAdapter = {
  id: 'pi',
  humanResumeCommand: (id) => (isSessionId(id) ? `pi --session ${id}` : null),
  resolveConfig(options = {}) {
    return resolveHarnessModelAndEffort({
      ...options,
      targetId: 'pi',
      transformModel: assertModel,
    });
  },
  buildInvocation({
    kind = 'send',
    prompt,
    model,
    effort,
    workspace,
    readonly = false,
    permissions = 'unrestricted',
    conversationId = null,
  }) {
    if (permissions === 'restricted') {
      throw new Error('Pi does not support --restricted because it has no native sandbox.');
    }
    const args = ['--mode', 'json', '--print'];
    if (kind === 'ask') args.push('--no-session');
    else if (conversationId !== null) {
      if (!isSessionId(conversationId)) throw new Error('invalid Pi session ID for --session');
      args.push('--session', conversationId);
    }
    if (kind === 'ask' || readonly) {
      args.push('--tools', READONLY_TOOLS, '--no-mcp', '--no-extensions', '--offline');
    }
    if (model) args.push('--model', assertModel(model));
    if (effort) {
      if (typeof effort !== 'string' || effort.startsWith('-')) {
        throw new Error('invalid --effort for pi (expected a Pi thinking level)');
      }
      args.push('--thinking', effort);
    }
    return { args, stdinText: prompt, cwd: workspace };
  },
  parseForegroundOutput: (opts) => replayForegroundNdjson({ ...opts, adapter: piAdapter }),
  createStreamSession: createPiStreamSession,
};
