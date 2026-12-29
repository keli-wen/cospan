import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  CLAUDE_MEM_MAX_RESPONSE_BYTES,
  CLAUDE_MEM_USER_AGENT,
  createClaudeMemClient,
  deriveClaudeMemProject,
  getClaudeMemMcpPresets,
  parseSafeJson,
  recallFlowClaudeMemContext,
  redactClaudeMemSecrets,
  sanitizeClaudeMemMetadata,
  sanitizeClaudeMemText,
  stripPrivateTags,
  validateClaudeMemProject,
  validateClaudeMemWorkerUrl,
} from '../../src/runtime/claude-mem.mjs';
import { agent } from '../../src/runtime/flow/index.mjs';

function startMockWorker(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      bodyText,
      body: bodyText ? JSON.parse(bodyText) : undefined,
    });
    await handler(req, res, bodyText);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('disabled by default performs zero HTTP calls and exposes pinned MCP presets', async () => {
  let hitCount = 0;
  const server = await startMockWorker((_req, res) => {
    hitCount += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"ok"}');
  });
  try {
    const client = createClaudeMemClient({ workerUrl: server.url, project: 'cospan-test' });
    assert.equal((await client.health()).disabled, true);
    assert.equal((await client.search({ query: 'auth' })).disabled, true);
    assert.equal(
      (await client.semanticContext({ query: 'long enough query text 1234' })).disabled,
      true
    );
    assert.equal((await client.timeline({ anchor: 1 })).disabled, true);
    assert.equal((await client.getObservationsBatch({ ids: [1] })).disabled, true);
    assert.equal((await client.saveMemory({ text: 'hello' })).disabled, true);
    assert.equal(await recallFlowClaudeMemContext({ query: 'test query' }), null);
    assert.equal(hitCount, 0);

    const presets = getClaudeMemMcpPresets();
    assert.equal(presets.stdio.command, 'npx');
    assert.deepEqual(presets.stdio.args, ['-y', 'claude-mem@17.18.1', 'mcp']);
    assert.equal(presets.stdio.requiresApiKey, false);
    assert.equal(presets.hosted.url, 'https://cmem.ai/api/mcp');
    assert.equal(presets.hosted.oauthRegisterUrl, 'https://cmem.ai/oauth/register');
  } finally {
    await server.close();
  }
});

test('per-request URL/token revalidation, loopback default, and remote https gate', async () => {
  assert.doesNotThrow(() => validateClaudeMemWorkerUrl('http://127.0.0.1:37777'));
  assert.doesNotThrow(() => validateClaudeMemWorkerUrl('http://localhost:37777'));
  assert.doesNotThrow(() => validateClaudeMemWorkerUrl('http://[::1]:37777'));
  assert.doesNotThrow(() => validateClaudeMemWorkerUrl('http://[::ffff:127.0.0.1]:37777'));
  assert.throws(() => validateClaudeMemWorkerUrl('http://example.com:37777'));
  assert.throws(() =>
    validateClaudeMemWorkerUrl('http://example.com:37777', { allowRemote: true })
  );
  assert.doesNotThrow(() =>
    validateClaudeMemWorkerUrl('https://mem.example.com', { allowRemote: true })
  );
  assert.throws(() => validateClaudeMemWorkerUrl('http://user:pass@127.0.0.1:37777'));
  assert.throws(() => validateClaudeMemWorkerUrl('http://127.0.0.1:37777?utm_source=x'));
  assert.throws(() => validateClaudeMemWorkerUrl('http://127.0.0.1:37777#frag'));
  assert.throws(() => validateClaudeMemWorkerUrl('http://127.0.0.1:37777\r\n'));

  const server = await startMockWorker((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ observations: [{ id: 1, project: 'p1' }] }));
  });
  try {
    const mutableCfg = { enabled: true, workerUrl: server.url, project: 'p1', token: 'tok-1' };
    const client = createClaudeMemClient(mutableCfg);
    const first = await client.search({ query: 'one' });
    assert.equal(first.ok, true);
    assert.equal(server.requests[0].headers['x-claude-mem-token'], 'tok-1');
    assert.equal(server.requests[0].headers.authorization, 'Bearer tok-1');

    mutableCfg.token = 'tok-2';
    await client.search({ query: 'two' });
    assert.equal(server.requests[1].headers['x-claude-mem-token'], 'tok-2');

    mutableCfg.workerUrl = 'http://192.0.2.10:37777';
    await assert.rejects(() => client.search({ query: 'three' }), /loopback/);
  } finally {
    await server.close();
  }
});

test('health omits auth; User-Agent set; Origin/Referer/Sec-Fetch-* never emitted', async () => {
  const server = await startMockWorker((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/health') {
      res.end('{"status":"ok"}');
      return;
    }
    res.end(JSON.stringify({ observations: [{ id: 9, project: 'cospan-a', title: 'ok' }] }));
  });
  try {
    const client = createClaudeMemClient({
      enabled: true,
      workerUrl: server.url,
      project: 'cospan-a',
      token: 'secret-token',
    });
    const health = await client.health();
    assert.equal(health.ok, true);
    const hReq = server.requests[0].headers;
    assert.equal(hReq['user-agent'], CLAUDE_MEM_USER_AGENT);
    assert.equal(hReq['x-claude-mem-token'], undefined);
    assert.equal(hReq.authorization, undefined);
    assert.equal(hReq.origin, undefined);
    assert.equal(hReq.referer, undefined);
    assert.equal(
      Object.keys(hReq).some((k) => k.startsWith('sec-fetch-')),
      false
    );

    const search = await client.search({
      query: 'decision',
      obsType: 'decision',
      resultType: 'observations',
    });
    assert.equal(search.ok, true);
    const sReq = server.requests[1];
    assert.match(sReq.url, /obs_type=decision/);
    assert.match(sReq.url, /type=observations/);
    assert.equal(sReq.headers['x-claude-mem-token'], 'secret-token');
    assert.equal(sReq.headers.authorization, 'Bearer secret-token');
  } finally {
    await server.close();
  }
});

test('semanticContext >= 20-char threshold, {context, count}, blank, and fallback', async () => {
  const server = await startMockWorker((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/context/semantic') {
      res.end(JSON.stringify({ context: 'Decision #7: use pure ESM .mjs', count: 1 }));
      return;
    }
    if (req.url.startsWith('/api/search')) {
      res.end(
        JSON.stringify({
          observations: [{ id: 12, project: 'proj-x', obs_type: 'decision' }],
          sessions: [{ id: 2, project: 'other-proj' }],
          prompts: [{ id: 3, project: 'proj-x' }],
        })
      );
      return;
    }
    res.end('{}');
  });
  try {
    const client = createClaudeMemClient({
      enabled: true,
      workerUrl: server.url,
      project: 'proj-x',
    });

    const blank = await client.semanticContext({ query: '   ' });
    assert.equal(blank.ok, true);
    assert.equal(server.requests.length, 0);

    const shortRes = await client.semanticContext({ query: '1234567890123456789' });
    assert.equal(shortRes.ok, true);
    assert.equal(shortRes.data.fallback, true);
    assert.equal(shortRes.data.totalResults, 2);
    assert.equal(shortRes.data.observations.length, 1);
    assert.equal(shortRes.data.sessions.length, 0);
    assert.match(server.requests[0].url, /^\/api\/search\?/);

    const longRes = await client.semanticContext({ query: '12345678901234567890' });
    assert.equal(longRes.ok, true);
    assert.equal(longRes.data.fallback, false);
    assert.equal(longRes.data.context, 'Decision #7: use pure ESM .mjs');
    assert.equal(longRes.data.count, 1);
    assert.equal(server.requests[1].url, '/api/context/semantic');
    assert.equal(server.requests[1].body.q, '12345678901234567890');

    const recalled = await recallFlowClaudeMemContext({
      enabled: true,
      workerUrl: server.url,
      project: 'proj-x',
      query: '12345678901234567890',
    });
    assert.equal(recalled, 'Decision #7: use pure ESM .mjs');

    // HTTP_PROXY / HTTPS_PROXY env vars are ignored by direct node:http transport
    const prevProxy = process.env.HTTP_PROXY;
    process.env.HTTP_PROXY = 'http://127.0.0.1:1';
    try {
      const proxyFree = await client.health();
      assert.equal(proxyFree.ok, true);
    } finally {
      if (prevProxy === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = prevProxy;
    }

    // CLAUDE_MEM_PROJECT locks project against caller override and fails closed when empty
    const prevProj = process.env.CLAUDE_MEM_PROJECT;
    const reqsBefore = server.requests.length;
    try {
      process.env.CLAUDE_MEM_PROJECT = 'proj-locked';
      await assert.rejects(
        () =>
          recallFlowClaudeMemContext({
            enabled: true,
            workerUrl: server.url,
            project: 'proj-other',
            query: '12345678901234567890',
          }),
        /lock/
      );
      process.env.CLAUDE_MEM_PROJECT = '   ';
      await assert.rejects(
        () =>
          recallFlowClaudeMemContext({
            enabled: true,
            workerUrl: server.url,
            query: '12345678901234567890',
          }),
        /empty/
      );
      assert.equal(server.requests.length, reqsBefore);
    } finally {
      if (prevProj === undefined) delete process.env.CLAUDE_MEM_PROJECT;
      else process.env.CLAUDE_MEM_PROJECT = prevProj;
    }
  } finally {
    await server.close();
  }
});

test('timeline: anchor XOR query, isError, prose #n ignored, project isolation', async () => {
  const server = await startMockWorker((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.includes('anchor=999')) {
      res.end(JSON.stringify({ isError: true, timeline: '| #777 | leaked error |' }));
      return;
    }
    res.end(
      JSON.stringify({
        observations: [
          { id: 101, project: 'proj-a' },
          { id: 202, project: 'proj-other' },
        ],
        timeline: [
          '### User Prompt #555',
          'Inline prose mentioning #888 should be ignored.',
          '| #105 | Valid structural observation |',
        ].join('\n'),
      })
    );
  });
  try {
    const client = createClaudeMemClient({
      enabled: true,
      workerUrl: server.url,
      project: 'proj-a',
    });
    assert.equal((await client.timeline({})).ok, false);
    assert.equal((await client.timeline({ anchor: 1, query: 'both' })).ok, false);
    assert.equal(server.requests.length, 0);

    const errRes = await client.timeline({ anchor: 999 });
    assert.equal(errRes.ok, false);
    assert.equal(errRes.data, undefined);

    const okRes = await client.timeline({ query: 'esm decision' });
    assert.equal(okRes.ok, true);
    assert.deepEqual(okRes.data.observationIds, [101, 105]);
    assert.equal(okRes.data.observations.length, 1);
  } finally {
    await server.close();
  }
});

test('batch countAccess: false and saveMemory opt-in + redaction + empty refusal', async () => {
  const server = await startMockWorker((req, res, bodyText) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/observations/batch') {
      res.end(
        JSON.stringify({
          observations: [
            { id: 1, project: 'p1' },
            { id: 2, project: 'p2' },
          ],
        })
      );
      return;
    }
    if (req.url === '/api/memory/save') {
      const b = JSON.parse(bodyText || '{}');
      const ok = !String(b.text || '').includes('reject-me');
      res.end(JSON.stringify({ ok: true, saved: ok, id: 42 }));
      return;
    }
    res.end('{}');
  });
  try {
    const roClient = createClaudeMemClient({ enabled: true, workerUrl: server.url, project: 'p1' });
    const batch = await roClient.getObservationsBatch({ ids: [1, 2] });
    assert.equal(batch.ok, true);
    assert.equal(server.requests[0].body.countAccess, false);
    assert.deepEqual(batch.data.observations, [{ id: 1, project: 'p1' }]);

    const blockedSave = await roClient.saveMemory({ text: 'should not send' });
    assert.equal(blockedSave.ok, false);
    assert.equal(blockedSave.data.saved, false);
    assert.equal(server.requests.length, 1);

    const rwClient = createClaudeMemClient({
      enabled: true,
      allowSave: true,
      workerUrl: server.url,
      project: 'p1',
      token: 'rw-tok',
    });
    const saved = await rwClient.saveMemory({
      text: 'Keep <private attr="a>b">secret</private> token Bearer abcdefgh12345',
      title: 'Note sk-ant-api03-1234567890abcdef',
      metadata: { ghp_1234567890abcdef: 'AIzaSyD1234567890abcdef' },
    });
    assert.equal(saved.ok, true);
    const saveReq = server.requests[1];
    assert.equal(saveReq.headers['x-claude-mem-token'], 'rw-tok');
    assert.equal(saveReq.body.text, 'Keep  token [REDACTED]');
    assert.equal(saveReq.body.title, 'Note [REDACTED]');
    assert.deepEqual(saveReq.body.metadata, { '[REDACTED]': '[REDACTED]' });

    const emptySave = await rwClient.saveMemory({ text: '<private>only secret</private>' });
    assert.equal(emptySave.ok, false);
    assert.equal(server.requests.length, 2);

    // Un-monkeypatched 600,000-char saveMemory refuses locally via fixed default scan cap
    const oversizedSave = await rwClient.saveMemory({ text: 'A'.repeat(600_000) });
    assert.equal(oversizedSave.ok, false);
    assert.equal(oversizedSave.data.saved, false);
    assert.equal(oversizedSave.data.truncated, true);
    assert.equal(server.requests.length, 2);
  } finally {
    await server.close();
  }
});

test('2xx refusal, redirects, 1 MiB cap, Content-Length truncation, offline', async () => {
  let mode = 'refuse200';
  const server = http.createServer((_req, res) => {
    if (mode === 'refuse200') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"success":false}');
    } else if (mode === 'redirect') {
      res.writeHead(302, { location: 'http://127.0.0.1:1/evil' });
      res.end();
    } else if (mode === 'oversize') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ big: 'x'.repeat(CLAUDE_MEM_MAX_RESPONSE_BYTES + 100) }));
    } else if (mode === 'truncated') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '200' });
      res.write('{"partial":');
      res.socket.destroy();
    } else if (mode === 'deepjson') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('['.repeat(80) + '1' + ']'.repeat(80));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const client = createClaudeMemClient({
      enabled: true,
      allowSave: true,
      workerUrl: url,
      project: 'p',
    });
    assert.equal((await client.saveMemory({ text: 'hello' })).ok, false);

    mode = 'redirect';
    const redir = await client.health();
    assert.equal(redir.ok, false);
    assert.match(redir.error, /redirect/i);

    mode = 'oversize';
    const big = await client.health();
    assert.equal(big.ok, false);
    assert.match(big.error, /1 MiB/);

    mode = 'truncated';
    const trunc = await client.health();
    assert.equal(trunc.ok, false);

    mode = 'deepjson';
    const deep = await client.health();
    assert.equal(deep.ok, false);
    assert.match(deep.error, /depth/);
  } finally {
    await new Promise((r) => server.close(r));
  }

  const offlineClient = createClaudeMemClient({ enabled: true, workerUrl: url, project: 'p' });
  const off = await offlineClient.health();
  assert.equal(off.ok, false);
  assert.equal(off.offline, true);
});

test('linear-time <private> scrubber handles ReDoS, quotes, reconstructed guard, scan cap', () => {
  const start = performance.now();
  const nasty = '<private '.repeat(5000) + 'tail';
  const res = stripPrivateTags(nasty);
  const elapsed = performance.now() - start;
  assert.equal(res.ok, true);
  assert.equal(res.text.includes('tail'), false);
  assert.ok(elapsed < 50, `Expected linear-time <50ms, took ${elapsed}ms`);

  assert.equal(
    stripPrivateTags('A <private note="x > y">hidden <private>deep</private> still</private> B')
      .text,
    'A  B'
  );

  assert.equal(
    stripPrivateTags('<private>TOP_SECRET</pri<private>inner</private>vate>PUBLIC_TAIL').text,
    ''
  );
  assert.equal(
    stripPrivateTags('<pri<private>a</private>vate>SECRET</pri<private>b</private>vate>KEEP').text,
    'KEEP'
  );

  const capped = sanitizeClaudeMemText('<private>abc</private>', { maxSteps: 2 });
  assert.equal(capped.ok, false);
  assert.equal(capped.truncated, true);

  const exhausted = stripPrivateTags(
    '<pri<private>x</private>vate>secret</pri<private>y</private>vate>',
    { maxPasses: 1 }
  );
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.passExhausted, true);

  assert.match(
    redactClaudeMemSecrets('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----'),
    /REDACTED_PEM/
  );
  const meta = sanitizeClaudeMemMetadata({
    'Bearer secret_123456': '<private>x</private>AKIA1234567890ABCDEF',
  });
  assert.equal(meta.ok, true);
  assert.deepEqual(meta.metadata, { '[REDACTED]': '[REDACTED]' });

  assert.throws(() => validateClaudeMemProject(''));
  assert.throws(() => validateClaudeMemProject('proj\n2'));
  assert.throws(() => validateClaudeMemProject('other', 'locked'));
  assert.match(deriveClaudeMemProject('/tmp/cospan-repo'), /^cospan-repo-[0-9a-f]{8}$/);

  const hugeInt = parseSafeJson(`{"n":${'9'.repeat(4305)}}`);
  assert.equal(hugeInt.ok, false);
  assert.match(hugeInt.error, /digit limit/);

  const preset = agent('agy', { claudeMem: { enabled: false, project: 'p1' } });
  assert.equal(preset.claudeMem.enabled, false);
});
