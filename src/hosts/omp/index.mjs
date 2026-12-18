import path from 'node:path';
import { listActiveTargetIds } from '../../runtime/drivers/index.mjs';
import { lookupJob, repoRoot } from '../../runtime/jobs/store.mjs';
import { dispatch, startAgent } from './agents.mjs';

const ENTRY = 'cospan:job';
const LAUNCH = /\bcospan(?:\.mjs)?["']?\s+(?:send|continue|restart|flow\s+run)\b/u;
const MCP = /^(?:mcp__(?:[\w-]+_)?)?cospan_(?:send|continue|flow)$/u;

function receipt(line) {
  if (line.startsWith('{') && line.includes('"job_id"')) {
    try {
      const data = JSON.parse(line);
      if (data.target && typeof data.job_id === 'string') return data.job_id;
    } catch {
      // Other output may share the shell invocation.
    }
  }
  return (
    /^(?:Job|Flow) (\S+) started \(/u.exec(line)?.[1] ||
    /^Restarted \S+ as new job (\S+) \(/u.exec(line)?.[1]
  );
}

function* receipts(content, cwd) {
  for (const part of content) {
    if (part.type !== 'text') continue;
    for (const line of part.text.split('\n')) {
      const id = receipt(line.trim());
      if (id) yield { id, cwd };
    }
  }
}

function* launches({ toolName, input, details, content, isError }) {
  if (toolName === 'bash') {
    // omp can multiplex MCP calls in one shell result. Match each original MCP name
    // to its own cwd and raw receipt, not the combined (possibly truncated) output.
    let structured = false;
    for (const { inner, args } of details?.toolCommands ?? []) {
      if (!MCP.test(inner?.mcpToolName) || !inner.rawContent) continue;
      structured = true;
      if (!inner.isError && !args.list && !args.trace) {
        yield* receipts(inner.rawContent, args.cwd);
      }
    }
    if (structured || isError) return;
    const command = input.command;
    if (!command.includes('cospan')) return;
    if (!LAUNCH.test(command) && !command.split(/\s+/u).some((word) => MCP.test(word))) return;
  } else if (isError || !MCP.test(toolName) || input.list || input.trace) return;
  yield* receipts(content, input.cwd);
}

function pendingEntries(ctx, session) {
  const pending = new Map();
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type !== 'custom' || entry.customType !== ENTRY) continue;
    const data = entry.data;
    if (data.session !== session) continue;
    if (data.finished) pending.delete(data.id);
    else pending.set(data.id, data);
  }
  return pending.values();
}

function createHub(pi, session) {
  // The map contains handles, never job state. Reserve the receipt before awaiting startAgent.
  const handles = new Map();
  function attach(ctx, found, mirrored, restoring = false) {
    const { id } = found.job;
    if (handles.has(id)) return handles.get(id);
    const remember = (entry, passive) => {
      pi.appendEntry(ENTRY, { session, id: entry.job.id, root: entry.root, mirrored: passive });
    };
    const handle = startAgent(ctx, found, session, {
      mirrored,
      track(next) {
        handles.set(next.job.id, handle);
        remember(next, false);
      },
      settle(entry) {
        pi.appendEntry(ENTRY, { session, id: entry.job.id, finished: true });
      },
    });
    handles.set(id, handle);
    if (!restoring) remember(found, mirrored);
    handle.catch(() => handles.delete(id));
    return handle;
  }
  return { attach };
}

async function commandJob(cwd, session, args) {
  const [, target, rest] = /^(\S*)\s*([\s\S]*)$/u.exec(args.trim());
  if (target === 'attach' && rest) {
    const found = lookupJob(rest, repoRoot(cwd));
    if (!found) throw new Error(`No Cospan job ${rest} in this workspace`);
    return found;
  }
  const flags = ['send', '--to', target];
  let text = rest;
  while (text.startsWith('--')) {
    const match = /^(--readonly|--restricted|--raw|--)\s+([\s\S]*)$/u.exec(text);
    if (!match) throw new Error('Expected --readonly, --restricted, --raw or -- before task');
    text = match[2];
    if (match[1] === '--') break;
    flags.push(match[1]);
  }
  if (!listActiveTargetIds().includes(target) || !text) {
    throw new Error('Usage: /cospan <target> [--readonly] [--restricted] <task> or attach <id>');
  }
  return dispatch(cwd, session, flags, text);
}

export default function cospan(pi) {
  const hubs = new Map();
  function hub(session) {
    if (!hubs.has(session)) hubs.set(session, createHub(pi, session));
    return hubs.get(session);
  }

  pi.on('tool_result', async (event, ctx) => {
    if (!ctx.startAgent) return;
    const session = ctx.sessionManager.getSessionId();
    for (const { id, cwd } of launches(event)) {
      try {
        const found = lookupJob(id, repoRoot(path.resolve(ctx.cwd, cwd || '')));
        if (!found || (found.job.caller_session_id && found.job.caller_session_id !== session)) {
          continue;
        }
        await hub(session).attach(ctx, found, true);
      } catch (error) {
        ctx.ui.notify(`Cospan ${id}: ${error.message}. Retry /cospan attach ${id}`, 'warning');
      }
    }
  });

  async function restore(_event, ctx) {
    if (!ctx.startAgent) return;
    const session = ctx.sessionManager.getSessionId();
    for (const item of pendingEntries(ctx, session)) {
      const found = lookupJob(item.id, item.root);
      if (found) await hub(session).attach(ctx, found, item.mirrored, true);
    }
  }
  pi.on('session_start', restore);
  pi.on('session_switch', restore);
  pi.on('session_shutdown', (_event, ctx) => {
    hubs.delete(ctx.sessionManager.getSessionId());
  });
  pi.registerCommand('cospan', {
    description: 'Agent Hub: /cospan <agy|codex|claude|dsh|grok> <task> or /cospan attach <job-id>',
    async handler(args, ctx) {
      if (!ctx.startAgent) throw new Error('This omp session has no Agent Hub');
      const session = ctx.sessionManager.getSessionId();
      const found = await commandJob(ctx.cwd, session, args);
      const agent = await hub(session).attach(ctx, found, false);
      ctx.ui.notify(`agent://${agent.id} · ${found.job.id}`, 'info');
    },
  });
}
