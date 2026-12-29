import http from 'node:http';
import https from 'node:https';
import {
  CLAUDE_MEM_DEFAULT_TIMEOUT_MS,
  CLAUDE_MEM_DEFAULT_URL,
  CLAUDE_MEM_MAX_RESPONSE_BYTES,
  CLAUDE_MEM_USER_AGENT,
  isRecord,
  parseSafeJson,
  validateClaudeMemWorkerUrl,
  validateOptionalToken,
} from './claude-mem-sanitize.mjs';

const FORBIDDEN_REQUEST_HEADERS = new Set(['origin', 'referer']);

export function buildSafeHeaders({ includeAuth, token, hasJsonBody }) {
  const headers = {
    Accept: 'application/json',
    'User-Agent': CLAUDE_MEM_USER_AGENT,
  };
  if (hasJsonBody) headers['Content-Type'] = 'application/json';
  if (includeAuth && token) {
    headers['X-Claude-Mem-Token'] = token;
    headers.Authorization = `Bearer ${token}`;
  }
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_REQUEST_HEADERS.has(lower) || lower.startsWith('sec-fetch-')) {
      delete headers[key];
    }
  }
  return headers;
}

function parseContentLengthHeader(rawHeader, maxBytes) {
  if (rawHeader === undefined) return { ok: true, expectedLength: null };
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const trimmed = String(value ?? '').trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: 'Claude-Mem response had an invalid Content-Length header' };
  }
  const expectedLength = Number(trimmed);
  if (!Number.isSafeInteger(expectedLength) || expectedLength > maxBytes) {
    return { ok: false, error: 'Claude-Mem response exceeded 1 MiB limit' };
  }
  return { ok: true, expectedLength };
}

function readNodeResponse(res, maxBytes, expectedLength, resolve) {
  const chunks = [];
  let totalBytes = 0;
  let settled = false;
  const done = (result) => {
    if (settled) return;
    settled = true;
    resolve(result);
  };
  res.on('data', (chunk) => {
    if (settled) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBytes) {
      done({
        ok: false,
        offline: false,
        status: res.statusCode,
        securityError: true,
        error: 'Claude-Mem response exceeded 1 MiB limit',
      });
      res.destroy();
      return;
    }
    chunks.push(buf);
  });
  res.on('end', () => {
    if (settled) return;
    if (res.complete === false || (expectedLength !== null && totalBytes !== expectedLength)) {
      done({
        ok: false,
        offline: false,
        status: res.statusCode,
        securityError: true,
        error: 'Claude-Mem response stream was truncated',
      });
      return;
    }
    const parsed = parseSafeJson(Buffer.concat(chunks, totalBytes).toString('utf8'));
    if (!parsed.ok) {
      done({
        ok: false,
        offline: false,
        status: res.statusCode,
        securityError: true,
        error: parsed.error,
      });
      return;
    }
    done({ ok: true, offline: false, status: res.statusCode || 200, data: parsed.data });
  });
  res.on('aborted', () =>
    done({
      ok: false,
      offline: false,
      status: res.statusCode,
      securityError: true,
      error: 'Claude-Mem response aborted',
    })
  );
  res.on('close', () =>
    done({
      ok: false,
      offline: false,
      status: res.statusCode,
      securityError: true,
      error: 'Claude-Mem response closed',
    })
  );
  res.on('error', () =>
    done({ ok: false, offline: false, status: res.statusCode, error: 'Claude-Mem response error' })
  );
}

export function nodeHttpRequestJson(
  endpoint,
  { method, headers, body, timeoutMs, maxBytes, signal }
) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, offline: true, error: 'Claude-Mem request aborted' });
      return;
    }
    const transport = endpoint.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    const req = transport.request(
      endpoint,
      { method, headers, timeout: timeoutMs, agent: false },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.destroy();
          finish({
            ok: false,
            offline: false,
            status,
            securityError: true,
            error: `Claude-Mem rejected redirect (${status})`,
          });
          return;
        }
        const clCheck = parseContentLengthHeader(res.headers['content-length'], maxBytes);
        if (!clCheck.ok) {
          res.destroy();
          finish({ ok: false, offline: false, status, securityError: true, error: clCheck.error });
          return;
        }
        readNodeResponse(res, maxBytes, clCheck.expectedLength, finish);
      }
    );
    const onAbort = () => {
      req.destroy(new Error('aborted'));
      finish({ ok: false, offline: true, error: 'Claude-Mem request aborted' });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, offline: true, error: 'Claude-Mem worker request timed out' });
    });
    req.on('error', () => {
      signal?.removeEventListener('abort', onAbort);
      finish({ ok: false, offline: true, error: 'Claude-Mem worker unreachable' });
    });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export function resolveLiveConfig(configOrGetter) {
  const raw = typeof configOrGetter === 'function' ? configOrGetter() : configOrGetter;
  return isRecord(raw) ? raw : {};
}

function buildEndpointUrl(baseUrl, routePath, queryParams) {
  const pathClean = routePath.startsWith('/') ? routePath : `/${routePath}`;
  const url = new URL(`${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, '')}${pathClean}`);
  if (queryParams) {
    for (const [k, v] of Object.entries(queryParams)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
  }
  return url;
}

export async function performClaudeMemRequest(
  configOrGetter,
  { method, path, query, body, includeAuth, signal }
) {
  const cfg = resolveLiveConfig(configOrGetter);
  if (cfg.enabled !== true) {
    return {
      ok: false,
      offline: false,
      disabled: true,
      error: 'Claude-Mem integration is disabled',
    };
  }
  if (cfg.transport && typeof cfg.transport !== 'function') {
    throw new Error('Claude-Mem transport override must be a function');
  }
  const allowRemote = cfg.allowRemote === true;
  const rawUrl = cfg.workerUrl ?? cfg.baseUrl ?? CLAUDE_MEM_DEFAULT_URL;
  const baseUrl = validateClaudeMemWorkerUrl(rawUrl, { allowRemote });
  const token = validateOptionalToken(cfg.token);
  const timeoutMs =
    typeof cfg.timeoutMs === 'number' && cfg.timeoutMs > 0
      ? cfg.timeoutMs
      : CLAUDE_MEM_DEFAULT_TIMEOUT_MS;
  const endpoint = buildEndpointUrl(baseUrl, path, query);
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  const headers = buildSafeHeaders({ includeAuth, token, hasJsonBody: serialized !== undefined });
  const runner = cfg.transport ?? nodeHttpRequestJson;
  return runner(endpoint, {
    method,
    headers,
    body: serialized,
    timeoutMs,
    maxBytes: CLAUDE_MEM_MAX_RESPONSE_BYTES,
    signal,
  });
}
