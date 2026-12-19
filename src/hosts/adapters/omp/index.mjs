import path from 'node:path';
import {
  callerSessionFor,
  dispatchHostJob,
  listHostTargets,
  lookupHostJob,
} from '../../job-stream.mjs';
import { startAgent } from './hub.mjs';

const ENTRY = 'cospan:job';
const USAGE = '/cospan <target> [--readonly] [--restricted] [--raw] <task> or /cospan attach <id>';
const LAUNCH = /\bcospan(?:\.mjs)?["']?\s+(?:send|continue|restart|flow(?!\s+(?:list|trace)\b))\b/u;
const MCP = /^(?:mcp__(?:[\w-]+_)?)?cospan_(?:send|continue|flow)$/u;

function receipt(line) {
  if (line.startsWith('{') && line.includes('"job_id"')) {
    try {
      const data = JSON.parse(line);
      // `observe` also returns a target and job_id, but is not a dispatch receipt.
      if (data.status !== 'running' || !data.permissions || !data.target) return;
      if (typeof data.job_id === 'string' && data.job_id) return data.job_id;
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

function launchDirectory(command) {
  // Recognize a leading literal `cd DIR && ...` without evaluating shell expressions.
  const match = /^\s*cd\s+(?:"([^"$`]+)"|'([^']+)'|([^\s;&|$`]+))\s*&&/u.exec(command);
  return match && (match[1] || match[2] || match[3]);
}

function isLaunchResult(args, isError) {
  return !isError && !args.list && !args.trace;
}

function* launches({ toolName, input, details, content, isError }) {
  if (toolName !== 'bash') {
    if (MCP.test(toolName) && isLaunchResult(input, isError)) {
      yield* receipts(content, input.cwd);
    }
    return;
  }

  // Read original MCP results before scanning stdout: it may mix multiple workspaces,
  // ordinary CLI launches and unrelated commands, even ones that fail afterwards.
  const seen = new Set();
  let structured = false;
  for (const { inner, args } of details?.toolCommands ?? []) {
    if (!MCP.test(inner?.mcpToolName) || !inner.rawContent) continue;
    structured = true;
    if (!isLaunchResult(args, inner.isError)) continue;
    for (const launch of receipts(inner.rawContent, args.cwd)) {
      seen.add(launch.id);
      yield launch;
    }
  }
  const command = input.command;
  if (!command.includes('cospan')) return;
  if (!LAUNCH.test(command) && (structured || !command.split(/\s+/u).some((w) => MCP.test(w)))) {
    return;
  }
  for (const launch of receipts(content, input.cwd || launchDirectory(command))) {
    if (!seen.has(launch.id)) yield launch;
  }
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
  async function attach(ctx, found, mirrored, restoring = false) {
    const { id } = found.job;
    if (handles.has(id)) return handles.get(id);
    let settled = false;
    const remember = (entry, passive) => {
      pi.appendEntry(ENTRY, { session, id: entry.job.id, root: entry.root, mirrored: passive });
    };
    const handle = startAgent(ctx, found, session, {
      mirrored,
      track(next) {
        handles.set(next.job.id, handle);
        remember(next, false);
      },
      release(entry) {
        handles.delete(entry.job.id);
      },
      settle(entry) {
        settled = true;
        pi.appendEntry(ENTRY, { session, id: entry.job.id, finished: true });
      },
    }).catch((error) => {
      handles.delete(id);
      throw new Error(
        `${error.message}. Job ${id} already exists. Retry /cospan attach ${id} ` +
          `or stop it with cospan cancel ${id}.`,
        { cause: error }
      );
    });
    handles.set(id, handle);
    // A fast replay can finish before the Hub resolves registration.
    const agent = await handle;
    if (!restoring && !settled) remember(found, mirrored);
    return agent;
  }
  return { attach };
}

async function commandJob(cwd, session, args) {
  const [, target, rest] = /^(\S*)\s*([\s\S]*)$/u.exec(args.trim());
  if (target === 'attach' && rest) {
    const found = lookupHostJob(rest, cwd);
    if (!found) throw new Error(`No Cospan job ${rest} in this workspace`);
    return found;
  }
  const flags = [];
  let text = rest;
  while (text.startsWith('--')) {
    const match = /^(--readonly|--restricted|--raw|--)\s+([\s\S]*)$/u.exec(text);
    if (!match) throw new Error('Expected --readonly, --restricted, --raw or -- before task');
    text = match[2];
    if (match[1] === '--') break;
    flags.push(match[1]);
  }
  if (!listHostTargets().includes(target) || !text) {
    throw new Error(`Usage: ${USAGE}`);
  }
  return dispatchHostJob(target, text, { cwd, host: 'omp', session, flags });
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
        const found = lookupHostJob(id, path.resolve(ctx.cwd, cwd || ''));
        if (!found) continue;
        const caller = callerSessionFor(found.job);
        if (caller && caller !== session) continue;
        await hub(session).attach(ctx, found, true);
      } catch (error) {
        ctx.ui.notify(`Cospan ${id}: ${error.message}`, 'warning');
      }
    }
  });

  async function restore(_event, ctx) {
    if (!ctx.startAgent) return;
    const session = ctx.sessionManager.getSessionId();
    for (const item of pendingEntries(ctx, session)) {
      try {
        const found = lookupHostJob(item.id, item.root);
        if (found) await hub(session).attach(ctx, found, item.mirrored, true);
      } catch (error) {
        ctx.ui.notify(`Cospan ${item.id}: ${error.message}`, 'warning');
      }
    }
  }
  pi.on('session_start', restore);
  pi.on('session_switch', restore);
  pi.on('session_shutdown', (_event, ctx) => {
    hubs.delete(ctx.sessionManager.getSessionId());
  });
  pi.registerCommand('cospan', {
    description: USAGE.replace('target', listHostTargets().join('|')),
    async handler(args, ctx) {
      if (!ctx.startAgent) throw new Error('This omp session has no Agent Hub');
      const session = ctx.sessionManager.getSessionId();
      const found = await commandJob(ctx.cwd, session, args);
      const agent = await hub(session).attach(ctx, found, false);
      ctx.ui.notify(`agent://${agent.id} · ${found.job.id}`, 'info');
    },
  });
}
