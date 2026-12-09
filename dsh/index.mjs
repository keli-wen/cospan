import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callTool, TOOLS } from '../src/mcp/tools.mjs';
import {
  listGlobalRepos,
  resolveSidebarJobRoot,
  resolveSidebarRepo,
} from '../src/hosts/sidebar/global-index.mjs';
import {
  cancelBoardJob,
  deleteBoardJob,
  listWorkspaceBoard,
  readBoardJobDetail,
} from '../src/hosts/sidebar/state.mjs';

const DSH_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(DSH_DIR, '..');
const COSPAN_BIN = path.join(REPO_ROOT, 'bin', 'cospan.mjs');
const SKILLS_ROOT = path.join(REPO_ROOT, 'skills');
const PROVIDER_NAME = 'cospan';
const BUNDLED_SKILL_RANK = 600;

export const name = 'cospan';

function parseSkillMarkdown(raw, fallbackName) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(raw);
  if (!match) {
    return { name: fallbackName, description: `Cospan skill (${fallbackName})`, body: raw };
  }
  const [, frontmatter, body] = match;
  const descMatch = /^description:\s*(.+)$/mu.exec(frontmatter);
  const userInvocable = !/^user-invocable:\s*false\s*$/mu.test(frontmatter);
  return {
    name: fallbackName,
    description: descMatch
      ? descMatch[1].trim().replace(/^["']|["']$/gu, '')
      : `Cospan skill (${fallbackName})`,
    userInvocable,
    body,
  };
}

function normalizeSkillPath(p) {
  return String(p || '').replaceAll('\\', '/');
}

function hydrateSkillBody(body, skillDir) {
  return body
    .replaceAll('<skill-dir>', normalizeSkillPath(skillDir))
    .replaceAll('<plugin-root>', normalizeSkillPath(REPO_ROOT));
}

function loadSkillCandidates() {
  if (!fs.existsSync(SKILLS_ROOT)) return [];
  const candidates = [];
  for (const entry of fs.readdirSync(SKILLS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(SKILLS_ROOT, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    try {
      const raw = fs.readFileSync(skillFile, 'utf8');
      const exposedName = entry.name.startsWith('cospan-') ? entry.name : `cospan-${entry.name}`;
      const parsed = parseSkillMarkdown(raw, exposedName);
      candidates.push({
        name: parsed.name,
        description: parsed.description,
        invocation: {
          modelInvocable: true,
          userInvocable: parsed.userInvocable !== false,
        },
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: { kind: 'directory', path: skillDir },
        rank: BUNDLED_SKILL_RANK,
        locator: pathToFileURL(skillFile),
        _skillFile: skillFile,
      });
    } catch {}
  }
  return candidates;
}

function resolveSessionCwd(ctx, agent) {
  const fromHeader = agent?.session?.header?.cwd;
  if (typeof fromHeader === 'string' && fromHeader.trim()) return fromHeader;
  const fromPolicy = ctx.get?.('sandboxPolicy')?.workspaceRoot;
  if (typeof fromPolicy === 'string' && fromPolicy.trim()) return fromPolicy;
  return null;
}

function resolveSessionId(agent) {
  const direct = agent?.session?.id || agent?.session?.header?.id || null;
  return typeof direct === 'string' && direct.trim() ? direct.trim() : null;
}

function buildDshToolParameters(inputSchema) {
  const required = (inputSchema.required || []).filter((key) => key !== 'cwd');
  return {
    type: 'object',
    additionalProperties: false,
    properties: inputSchema.properties || {},
    ...(required.length ? { required } : {}),
  };
}

function registerCospanTool(toolCtx, toolDef) {
  toolCtx.tools.register({
    name: toolDef.name,
    description: toolDef.description,
    parameters: buildDshToolParameters(toolDef.inputSchema),
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          output: { type: 'string' },
        },
        required: ['ok', 'output'],
      },
      render: (_args, value) => [{ type: 'text', text: value.output }],
    },
    async execute(args, exec) {
      const cwd = args?.cwd || resolveSessionCwd(toolCtx, exec?.agent);
      if (!cwd) {
        return {
          ok: false,
          output: 'Error: Could not resolve workspace cwd from active DSH session.',
        };
      }
      const sessionId = resolveSessionId(exec?.agent);
      const env = {
        COSPAN_CALLER_HOST: 'dsh',
        ...(sessionId ? { COSPAN_CALLER_SESSION_ID: sessionId } : {}),
      };
      const res = await callTool(COSPAN_BIN, toolDef.name, { ...args, cwd }, { env });
      const text = res.content?.map((c) => c.text).join('\n') || '';
      return { ok: !res.isError, output: text };
    },
  });
}

function parseCtlInput(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return { ok: true, payload: { action: 'list' } };
  if (trimmed.startsWith('{')) {
    try {
      return { ok: true, payload: JSON.parse(trimmed) };
    } catch (err) {
      return { ok: false, error: `Invalid JSON payload for /cospan-ctl: ${err.message}` };
    }
  }
  const [action = 'list', ...rest] = trimmed.split(/\s+/u);
  return { ok: true, payload: { action, id: rest.join(' ') } };
}

function extractCtlJobId(payload) {
  return String(payload?.id || payload?.jobId || '').trim();
}

function ctlJsonResponse(kind, body) {
  return { kind, text: JSON.stringify(body) };
}

function ctlError(status, error) {
  return { ok: false, status, body: { ok: false, error } };
}

function listCtlBoard(roots, callerSessionId, payload) {
  const repo = payload.repo === undefined ? undefined : resolveSidebarRepo(roots, payload.repo);
  if (repo === null) return ctlError(404, 'Unknown repository.');
  const { scope, kind, limit, offset, focusId } = payload;
  const board = listWorkspaceBoard(roots, {
    callerSessionId,
    scope,
    repo,
    kind,
    limit,
    offset,
    focusId,
  });
  return { ok: true, status: 200, body: { ok: true, ...board } };
}

async function runCtlAction(roots, sessionId, payload, canMutate) {
  const action = String(payload?.action || 'list').trim();
  if (action === 'repos') {
    const index = listGlobalRepos(roots, { callerSessionId: sessionId });
    return { ok: true, status: 200, body: { ok: true, ...index } };
  }
  if (action === 'list') return listCtlBoard(roots, sessionId, payload);
  if (!['detail', 'cancel', 'delete'].includes(action)) {
    return ctlError(400, `Unknown /cospan-ctl action "${action}"`);
  }
  if (action !== 'detail' && !canMutate) return ctlError(401, 'Unauthorized mutation.');
  const id = extractCtlJobId(payload);
  if (!id) return ctlError(400, `${action} requires a job id.`);
  const root = resolveSidebarJobRoot(roots, payload.repo, id);
  if (!root) {
    const error = `No job "${id}" recorded in this repository.`;
    return {
      ok: false,
      status: 404,
      body: { ok: false, job_id: id, status: null, error, message: error },
    };
  }
  if (action === 'detail') {
    const detail = readBoardJobDetail(root, id);
    return { ok: detail.ok, status: detail.ok ? 200 : 404, body: detail };
  }
  const options = { includeFlowRepos: Boolean(payload.repo) };
  const res =
    action === 'delete'
      ? deleteBoardJob(root, id, options)
      : await cancelBoardJob(root, id, options);
  const conflict = action === 'delete' && res.status === 'running';
  const status = res.ok ? 200 : conflict ? 409 : res.status === null ? 404 : 400;
  return { ok: res.ok, status, body: res };
}

async function dispatchCtlAction(roots, sessionId, payload) {
  const res = await runCtlAction(roots, sessionId, payload, true);
  return ctlJsonResponse(res.ok ? 'success' : 'error', res.body);
}

function normalizeAbsoluteCwd(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const dir = raw.startsWith('file://') ? fileURLToPath(raw) : raw.trim();
    return path.isAbsolute(dir) ? dir : null;
  } catch {
    return null;
  }
}

function recordedRoots(header) {
  const uris = Array.isArray(header?.workspaceUris) ? header.workspaceUris : [];
  const roots = [header?.cwd, ...uris].map(normalizeAbsoluteCwd).filter(Boolean);
  return roots.length ? [...new Set(roots)] : null;
}

async function resolveRecordedSessionRoots(ctx, sessionId) {
  const live = ctx.get?.('sessions')?.get?.(sessionId);
  const liveRoots = recordedRoots(live?.header);
  if (liveRoots) return liveRoots;
  const persistence = ctx.get?.('sessionPersistence');
  if (typeof persistence?.stat !== 'function') return null;
  try {
    const stored = await persistence.stat(sessionId);
    return recordedRoots(stored?.header);
  } catch {
    return null;
  }
}

function ctlHttpJson(body, status, token) {
  const headers = { 'cache-control': 'no-store' };
  if (token) headers['X-Sidecar-Token'] = token;
  return Response.json(body, { status, headers });
}

async function handleCospanCtlFetch(connCtx, req, mutationToken) {
  let payload;
  try {
    payload = await req.json();
  } catch {
    return ctlHttpJson({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return ctlHttpJson({ ok: false, error: 'Request body must be a JSON object.' }, 400);
  }
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
  if (!sessionId) {
    return ctlHttpJson({ ok: false, error: 'Missing sessionId.' }, 400);
  }
  const roots = await resolveRecordedSessionRoots(connCtx, sessionId);
  if (!roots) {
    return ctlHttpJson({ ok: false, error: 'Unknown or unresolvable DSH session.' }, 404);
  }
  const canMutate = req.headers.get('X-Sidecar-Token') === mutationToken;
  const res = await runCtlAction(roots, sessionId, payload, canMutate);
  return ctlHttpJson(res.body, res.status, res.ok ? mutationToken : undefined);
}

function registerCospanCtlApi(connCtx) {
  if (typeof connCtx.connection?.fetch?.register !== 'function') return;
  // The native connection route applies DSH's authentication, origin and CSRF checks.
  const mutationToken = randomBytes(32).toString('base64url');
  connCtx.effect(
    () =>
      connCtx.connection.fetch.register({
        path: '/api/cospan/ctl',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (req) => handleCospanCtlFetch(connCtx, req, mutationToken),
      }),
    'cospan: sidebar control API'
  );
}

function registerCospanCtlCommand(cmdCtx) {
  cmdCtx.commands.register({
    name: 'cospan-ctl',
    description: 'Query, cancel, or delete Cospan workspace delegation jobs for the sidebar UI',
    input: {
      hint: '{"action":"list"}',
    },
    recordInput: false,
    async handler({ agent, rawInput }) {
      const roots = recordedRoots(agent?.session?.header) || resolveSessionCwd(cmdCtx, agent);
      if (!roots) {
        return {
          kind: 'error',
          text: JSON.stringify({
            ok: false,
            error: 'Could not resolve workspace cwd from active DSH session.',
          }),
        };
      }
      const parsed = parseCtlInput(rawInput);
      if (!parsed.ok) {
        return {
          kind: 'error',
          text: JSON.stringify({ ok: false, error: parsed.error }),
        };
      }
      const sessionId = resolveSessionId(agent);
      return dispatchCtlAction(roots, sessionId, parsed.payload);
    },
  });
}

export function apply(ctx) {
  ctx.inject(['skills'], (skillCtx) => {
    const provider = {
      name: PROVIDER_NAME,
      list: async () => loadSkillCandidates(),
      async get(candidate) {
        const skillFile = candidate._skillFile;
        const raw = fs.readFileSync(skillFile, 'utf8');
        const parsed = parseSkillMarkdown(raw, candidate.name);
        const skillDir = candidate.resourceBase?.path || path.dirname(skillFile);
        return {
          name: parsed.name,
          description: parsed.description,
          invocation: candidate.invocation,
          provider: PROVIDER_NAME,
          source: 'bundled',
          resourceBase: candidate.resourceBase,
          content: hydrateSkillBody(parsed.body, skillDir),
        };
      },
    };
    skillCtx.effect(
      () => skillCtx.skills.registerProvider(() => provider),
      'cospan: skills provider'
    );
  });

  ctx.inject(['tools'], (toolCtx) => {
    for (const toolDef of TOOLS) {
      registerCospanTool(toolCtx, toolDef);
    }
  });

  ctx.inject(['commands'], (cmdCtx) => {
    registerCospanCtlCommand(cmdCtx);
  });

  ctx.inject(['connection'], (connCtx) => {
    registerCospanCtlApi(connCtx);
  });
}

export default { name, apply };
