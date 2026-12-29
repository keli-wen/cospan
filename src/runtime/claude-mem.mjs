import {
  CLAUDE_MEM_DEFAULT_URL,
  deriveClaudeMemProject,
  filterByClaudeMemProject,
  isRecord,
  sanitizeClaudeMemMetadata,
  sanitizeClaudeMemText,
  validateClaudeMemProject,
} from './claude-mem-sanitize.mjs';
import { performClaudeMemRequest, resolveLiveConfig } from './claude-mem-http.mjs';

export {
  CLAUDE_MEM_DEFAULT_TIMEOUT_MS,
  CLAUDE_MEM_DEFAULT_URL,
  CLAUDE_MEM_MAX_RESPONSE_BYTES,
  CLAUDE_MEM_USER_AGENT,
  deriveClaudeMemProject,
  filterByClaudeMemProject,
  parseSafeJson,
  redactClaudeMemSecrets,
  sanitizeClaudeMemMetadata,
  sanitizeClaudeMemText,
  stripPrivateTags,
  validateClaudeMemProject,
  validateClaudeMemWorkerUrl,
} from './claude-mem-sanitize.mjs';

export const CLAUDE_MEM_MIN_SEMANTIC_CHARS = 20;

export const CLAUDE_MEM_STDIO_MCP_PRESET = Object.freeze({
  name: 'claude-mem',
  transport: 'stdio',
  command: 'npx',
  args: Object.freeze(['-y', 'claude-mem@17.18.1', 'mcp']),
  installCommand: 'npx claude-mem install',
  requirements: 'Node ^20.19.0 || >=22.12.0 and Bun >=1.2.16',
  requiresApiKey: false,
});

export const CLAUDE_MEM_HOSTED_MCP_PRESET = Object.freeze({
  name: 'claude-mem-hosted',
  transport: 'streamable-http',
  url: 'https://cmem.ai/api/mcp',
  authMode: 'oauth2-pkce-dcr',
  oauthRegisterUrl: 'https://cmem.ai/oauth/register',
  requiresStaticApiKey: false,
});

export function getClaudeMemMcpPresets() {
  return {
    stdio: {
      ...CLAUDE_MEM_STDIO_MCP_PRESET,
      args: [...CLAUDE_MEM_STDIO_MCP_PRESET.args],
    },
    hosted: { ...CLAUDE_MEM_HOSTED_MCP_PRESET },
  };
}

function normalizeSearchPayload(data, project) {
  if (Array.isArray(data)) {
    const filtered = filterByClaudeMemProject(data, project);
    return {
      observations: filtered,
      sessions: [],
      prompts: [],
      results: filtered,
      totalResults: filtered.length,
    };
  }
  if (!isRecord(data)) {
    return { observations: [], sessions: [], prompts: [], results: [], totalResults: 0 };
  }
  const observations = Array.isArray(data.observations)
    ? filterByClaudeMemProject(data.observations, project)
    : [];
  const sessions = Array.isArray(data.sessions)
    ? filterByClaudeMemProject(data.sessions, project)
    : [];
  const prompts = Array.isArray(data.prompts)
    ? filterByClaudeMemProject(data.prompts, project)
    : [];
  const results = Array.isArray(data.results)
    ? filterByClaudeMemProject(data.results, project)
    : [...observations, ...sessions, ...prompts];
  const bucketCount = observations.length + sessions.length + prompts.length;
  return {
    observations,
    sessions,
    prompts,
    results,
    totalResults: bucketCount > 0 ? bucketCount : results.length,
  };
}

function extractTimelineText(data) {
  if (typeof data.timeline === 'string') return data.timeline;
  if (typeof data.markdown === 'string') return data.markdown;
  if (Array.isArray(data.content)) {
    const texts = data.content
      .filter((item) => isRecord(item) && item.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text);
    if (texts.length > 0) return texts.join('\n');
  }
  return undefined;
}

function extractStructuralTimelineIds(text) {
  const ids = new Set();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^(?:#{1,6}\s+)?User\s+Prompt\s*#\d+/i.test(line)) continue;
    const tableMatch = /^\|\s*#(\d+)\s*\|/.exec(line);
    const bulletMatch = !tableMatch
      ? /^(?:[-*]\s*)?(?:\*\*)?#(\d+)(?:\*\*)?(?=\s*(?:\||:|—|-|$))/.exec(line)
      : null;
    const match = tableMatch || bulletMatch;
    if (match) {
      const n = Number(match[1]);
      if (Number.isSafeInteger(n) && n > 0) ids.add(n);
    }
  }
  return [...ids];
}

function resolveProjectForCall(cfg, requestedProject) {
  let locked;
  if (cfg.project !== undefined) locked = validateClaudeMemProject(cfg.project);
  else if (cfg.workspaceDir !== undefined) locked = deriveClaudeMemProject(cfg.workspaceDir);
  if (!locked && requestedProject === undefined) {
    throw new Error('Claude-Mem project must be configured');
  }
  return validateClaudeMemProject(requestedProject ?? locked, locked);
}

function parseSemanticContextPayload(data, project) {
  const norm = normalizeSearchPayload(data, project);
  const rec = isRecord(data) ? data : {};
  const context = typeof rec.context === 'string' ? rec.context : '';
  const rawCount = rec.count;
  const count =
    typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0
      ? rawCount
      : norm.totalResults;
  return { ...norm, context, count, fallback: false };
}

function buildSearchQuery(params, project) {
  const query = { format: 'json', project };
  if (params.query !== undefined) query.query = params.query;
  if (params.obsType !== undefined) query.obs_type = params.obsType;
  if (params.resultType !== undefined) query.type = params.resultType;
  if (params.limit !== undefined) query.limit = params.limit;
  if (params.offset !== undefined) query.offset = params.offset;
  return query;
}

function buildTimelineResult(data, project) {
  const rec = isRecord(data) ? data : {};
  const rawItems = Array.isArray(rec.observations)
    ? rec.observations
    : Array.isArray(rec.items)
      ? rec.items
      : [];
  const observations = filterByClaudeMemProject(rawItems, project);
  const rawText = extractTimelineText(rec);
  const idSet = new Set();
  for (const item of observations) {
    const id = item.id ?? item.observation_id;
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) idSet.add(id);
  }
  if (rawText) {
    for (const id of extractStructuralTimelineIds(rawText)) idSet.add(id);
  }
  return {
    observationIds: [...idSet],
    observations,
    ...(rawText !== undefined ? { rawText } : {}),
  };
}

function validateSaveInput(cfg, params) {
  if (cfg.enabled !== true) {
    return {
      error: {
        ok: false,
        offline: false,
        disabled: true,
        data: { saved: false },
        error: 'Claude-Mem disabled',
      },
    };
  }
  if (cfg.allowSave !== true || params?.allowSave === false) {
    return {
      error: {
        ok: false,
        offline: false,
        data: { saved: false },
        error: 'Claude-Mem saveMemory requires allowSave: true',
      },
    };
  }
  const project = resolveProjectForCall(cfg, params?.project);
  const cleanText = sanitizeClaudeMemText(String(params?.text ?? ''));
  if (!cleanText.ok) {
    return {
      error: {
        ok: false,
        offline: false,
        data: { saved: false, truncated: Boolean(cleanText.truncated) },
        error: 'Claude-Mem refused write: <private> scan aborted safely',
      },
    };
  }
  if (!cleanText.text.trim()) {
    return {
      error: {
        ok: false,
        offline: false,
        data: { saved: false },
        error: 'Claude-Mem refused write: empty text',
      },
    };
  }
  const payload = { project, text: cleanText.text };
  if (params?.title !== undefined) {
    const cleanTitle = sanitizeClaudeMemText(String(params.title));
    if (!cleanTitle.ok) {
      return {
        error: {
          ok: false,
          offline: false,
          data: { saved: false, truncated: Boolean(cleanTitle.truncated) },
          error: 'Claude-Mem refused write: title scan aborted',
        },
      };
    }
    if (cleanTitle.text.trim()) payload.title = cleanTitle.text;
  }
  if (params?.metadata && isRecord(params.metadata)) {
    const cleanMeta = sanitizeClaudeMemMetadata(params.metadata);
    if (!cleanMeta.ok) {
      return {
        error: {
          ok: false,
          offline: false,
          data: { saved: false, truncated: Boolean(cleanMeta.truncated) },
          error: 'Claude-Mem refused write: metadata scan aborted',
        },
      };
    }
    payload.metadata = cleanMeta.metadata;
  }
  return { payload };
}

async function runHealth(cfgGetter, signal) {
  const res = await performClaudeMemRequest(cfgGetter, {
    method: 'GET',
    path: '/api/health',
    includeAuth: false,
    signal,
  });
  if (!res.ok) return res;
  if (res.status >= 400)
    return {
      ok: false,
      offline: false,
      status: res.status,
      error: `Health failed (${res.status})`,
    };
  return { ok: true, offline: false, status: res.status, data: res.data };
}

async function runSearch(cfgGetter, params, signal) {
  const cfg = resolveLiveConfig(cfgGetter);
  if (cfg.enabled !== true)
    return {
      ok: false,
      offline: false,
      disabled: true,
      error: 'Claude-Mem integration is disabled',
    };
  const project = resolveProjectForCall(cfg, params.project);
  const res = await performClaudeMemRequest(cfgGetter, {
    method: 'GET',
    path: '/api/search',
    query: buildSearchQuery(params, project),
    includeAuth: true,
    signal,
  });
  if (!res.ok) return res;
  if (res.status >= 400)
    return {
      ok: false,
      offline: false,
      status: res.status,
      error: `Search failed (${res.status})`,
    };
  return {
    ok: true,
    offline: false,
    status: res.status,
    data: normalizeSearchPayload(res.data, project),
  };
}

async function runSemanticContext(cfgGetter, params, signal) {
  const cfg = resolveLiveConfig(cfgGetter);
  if (cfg.enabled !== true)
    return {
      ok: false,
      offline: false,
      disabled: true,
      error: 'Claude-Mem integration is disabled',
    };
  const project = resolveProjectForCall(cfg, params?.project);
  const trimmed = String(params?.query ?? '').trim();
  if (!trimmed) {
    return {
      ok: true,
      offline: false,
      status: 200,
      data: {
        observations: [],
        sessions: [],
        prompts: [],
        results: [],
        totalResults: 0,
        context: '',
        count: 0,
        fallback: false,
      },
    };
  }
  if (trimmed.length >= CLAUDE_MEM_MIN_SEMANTIC_CHARS) {
    const body = {
      q: trimmed,
      project,
      ...(params?.limit !== undefined ? { limit: params.limit } : {}),
    };
    const res = await performClaudeMemRequest(cfgGetter, {
      method: 'POST',
      path: '/api/context/semantic',
      body,
      includeAuth: true,
      signal,
    });
    if (res.securityError) return res;
    if (res.ok && res.status < 400) {
      return {
        ok: true,
        offline: false,
        status: res.status,
        data: parseSemanticContextPayload(res.data, project),
      };
    }
  }
  const fallback = await runSearch(
    cfgGetter,
    { project, query: trimmed, limit: params?.limit },
    signal
  );
  if (!fallback.ok) return fallback;
  return {
    ok: true,
    offline: false,
    status: fallback.status,
    data: { ...fallback.data, context: '', count: fallback.data.totalResults, fallback: true },
  };
}

async function runTimeline(cfgGetter, params, signal) {
  const cfg = resolveLiveConfig(cfgGetter);
  if (cfg.enabled !== true)
    return {
      ok: false,
      offline: false,
      disabled: true,
      error: 'Claude-Mem integration is disabled',
    };
  const project = resolveProjectForCall(cfg, params.project);
  const hasAnchor =
    params.anchor !== undefined && params.anchor !== null && String(params.anchor).trim() !== '';
  const hasQuery =
    params.query !== undefined && params.query !== null && String(params.query).trim() !== '';
  if (hasAnchor === hasQuery)
    return { ok: false, offline: false, error: 'Claude-Mem timeline requires anchor XOR query' };
  const query = { project };
  if (hasAnchor) query.anchor = params.anchor;
  else query.query = String(params.query).trim();
  if (params.depthBefore !== undefined) query.depth_before = params.depthBefore;
  if (params.depthAfter !== undefined) query.depth_after = params.depthAfter;
  const res = await performClaudeMemRequest(cfgGetter, {
    method: 'GET',
    path: '/api/timeline',
    query,
    includeAuth: true,
    signal,
  });
  if (!res.ok) return res;
  if (res.status >= 400)
    return {
      ok: false,
      offline: false,
      status: res.status,
      error: `Timeline failed (${res.status})`,
    };
  if (isRecord(res.data) && res.data.isError === true) {
    return {
      ok: false,
      offline: false,
      status: res.status,
      error: 'Claude-Mem timeline returned isError: true',
    };
  }
  return {
    ok: true,
    offline: false,
    status: res.status,
    data: buildTimelineResult(res.data, project),
  };
}

async function runObservationsBatch(cfgGetter, params, signal) {
  const cfg = resolveLiveConfig(cfgGetter);
  if (cfg.enabled !== true)
    return {
      ok: false,
      offline: false,
      disabled: true,
      error: 'Claude-Mem integration is disabled',
    };
  const project = resolveProjectForCall(cfg, params.project);
  const ids = Array.isArray(params.ids) ? params.ids : [];
  if (ids.length === 0)
    return { ok: true, offline: false, status: 200, data: { observations: [] } };
  const res = await performClaudeMemRequest(cfgGetter, {
    method: 'POST',
    path: '/api/observations/batch',
    body: { ids, project, countAccess: false },
    includeAuth: true,
    signal,
  });
  if (!res.ok) return res;
  if (res.status >= 400)
    return {
      ok: false,
      offline: false,
      status: res.status,
      error: `Observations batch failed (${res.status})`,
    };
  const rawList = Array.isArray(res.data)
    ? res.data
    : isRecord(res.data) && Array.isArray(res.data.observations)
      ? res.data.observations
      : [];
  return {
    ok: true,
    offline: false,
    status: res.status,
    data: { observations: filterByClaudeMemProject(rawList, project) },
  };
}

async function runSaveMemory(cfgGetter, params, signal) {
  const cfg = resolveLiveConfig(cfgGetter);
  const checked = validateSaveInput(cfg, params);
  if (checked.error) return checked.error;
  const res = await performClaudeMemRequest(cfgGetter, {
    method: 'POST',
    path: '/api/memory/save',
    body: checked.payload,
    includeAuth: true,
    signal,
  });
  if (!res.ok) return { ...res, data: { saved: false } };
  if (res.status >= 400)
    return {
      ok: false,
      offline: false,
      status: res.status,
      data: { saved: false },
      error: `Save failed (${res.status})`,
    };
  const body = isRecord(res.data) ? res.data : {};
  if (body.success === false || body.saved === false || body.ok === false) {
    return {
      ok: false,
      offline: false,
      status: res.status,
      data: { saved: false },
      error: 'Claude-Mem worker refused save',
    };
  }
  return {
    ok: true,
    offline: false,
    status: res.status,
    data: { saved: true, ...(body.id !== undefined ? { id: body.id } : {}) },
  };
}

export function createClaudeMemClient(configOrGetter = {}) {
  return {
    getMcpPresets: getClaudeMemMcpPresets,
    health: (signal) => runHealth(configOrGetter, signal),
    search: (params = {}, signal) => runSearch(configOrGetter, params, signal),
    semanticContext: (params, signal) => runSemanticContext(configOrGetter, params, signal),
    timeline: (params = {}, signal) => runTimeline(configOrGetter, params, signal),
    getObservationsBatch: (params = {}, signal) =>
      runObservationsBatch(configOrGetter, params, signal),
    saveMemory: (params, signal) => runSaveMemory(configOrGetter, params, signal),
  };
}

function resolveFlowProject(options) {
  const envRaw = process.env.CLAUDE_MEM_PROJECT;
  if (envRaw !== undefined) {
    const envProj = validateClaudeMemProject(envRaw);
    if (options.project !== undefined) {
      return validateClaudeMemProject(options.project, envProj);
    }
    return envProj;
  }
  return options.project;
}

export async function recallFlowClaudeMemContext(options = {}) {
  const envEnabled =
    process.env.COSPAN_CLAUDE_MEM_ENABLED === '1' ||
    process.env.COSPAN_CLAUDE_MEM_ENABLED === 'true';
  const enabled = options.enabled !== undefined ? Boolean(options.enabled) : envEnabled;
  if (!enabled) return null;
  const query = String(options.query ?? '').trim();
  if (!query) return null;
  const project = resolveFlowProject(options);
  try {
    const client = createClaudeMemClient({
      enabled: true,
      workerUrl: options.workerUrl ?? process.env.COSPAN_CLAUDE_MEM_URL ?? CLAUDE_MEM_DEFAULT_URL,
      allowRemote: options.allowRemote ?? false,
      allowSave: false,
      project,
      workspaceDir: options.workspaceDir,
      token: options.token ?? process.env.CLAUDE_MEM_TOKEN,
      timeoutMs: options.timeoutMs ?? 3000,
      transport: options.transport,
    });
    const res = await client.semanticContext({ query, limit: options.limit ?? 5 }, options.signal);
    if (!res.ok || !res.data) return null;
    if (res.data.context && res.data.context.trim()) return res.data.context.trim();
    const lines = res.data.results
      .slice(0, 5)
      .map((r) => `- ${r.title || r.text || r.narrative || ''}`.trim())
      .filter((l) => l.length > 2);
    return lines.length > 0 ? lines.join('\n') : null;
  } catch {
    return null;
  }
}
