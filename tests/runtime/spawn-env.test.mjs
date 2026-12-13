import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildTargetEnv,
  inspectProxyEnv,
  LOOPBACK_NO_PROXY_HOSTS,
} from '../../src/runtime/targets/spawn-env.mjs';
import { buildChildEnv, COSPAN_BIN, FAKE_FILES, rmTree, runCospan } from '../helpers/windows.mjs';

const hosts = ['localhost', '127.0.0.1', '::1'];
const loopback = hosts.join(',');
const proxy = { HTTPS_PROXY: 'http://alice:secret@proxy.invalid:8080' };

test('proxy-free and blank proxy environments keep their original keys and values', () => {
  for (const base of [{}, { NO_PROXY: 'corp' }, { HTTP_PROXY: '  ', no_proxy: '*' }]) {
    const env = buildTargetEnv(Object.freeze(base), null, 'linux');
    assert.notEqual(env, base);
    assert.deepEqual(env, base);
    assert.deepEqual(inspectProxyEnv(base), {
      activeProxy: false,
      missingLoopback: [],
      optedOut: false,
      needsHint: false,
    });
  }
  assert.deepEqual(buildTargetEnv(proxy, { HTTPS_PROXY: undefined }), {});
});

test('any nonblank HTTP, HTTPS or ALL proxy activates only the three literal hosts', () => {
  assert.deepEqual(LOOPBACK_NO_PROXY_HOSTS, hosts);
  for (const key of ['HTTP_PROXY', 'https_proxy', 'ALL_PROXY', 'Http_Proxy', 'all_proxy']) {
    const base = { [key]: ' proxy ' };
    const env = buildTargetEnv(base, null, 'linux');
    assert.deepEqual(env, { ...base, NO_PROXY: loopback, no_proxy: loopback });
    assert.ok(!env.NO_PROXY.includes('[::1]'));
    assert.equal(inspectProxyEnv(base).activeProxy, true);
  }
});

test('POSIX mirrors a single list or wildcard and leaves distinct lists independent', () => {
  for (const key of ['NO_PROXY', 'no_proxy']) {
    for (const value of ['corp.internal', '*', '', '   ']) {
      const env = buildTargetEnv({ ...proxy, [key]: value }, null, 'linux');
      const expected = value === '*' ? '*' : [value.trim(), loopback].filter(Boolean).join(',');
      assert.equal(env.NO_PROXY, expected);
      assert.equal(env.no_proxy, expected);
    }
  }
  const base = { ...proxy, NO_PROXY: 'upper,localhost', no_proxy: 'lower,::1' };
  const env = buildTargetEnv(base, null, 'linux');
  assert.equal(env.NO_PROXY, 'upper,localhost,127.0.0.1,::1');
  assert.equal(env.no_proxy, 'lower,::1,localhost,127.0.0.1');
  assert.deepEqual(buildTargetEnv(env, null, 'linux'), env);
});

test('matching ignores case and spaces but preserves duplicates, ports and IPv6 tokens', () => {
  const list = 'Corp, LOCALHOST ,localhost,127.0.0.1:80,[::1],*.example';
  const base = Object.freeze({ ...proxy, NO_PROXY: list });
  const env = buildTargetEnv(base, null, 'linux');
  assert.equal(env.NO_PROXY, list + ',127.0.0.1,::1');
  assert.equal(env.no_proxy, env.NO_PROXY);
  assert.deepEqual(buildTargetEnv(env, null, 'linux'), env);
  assert.deepEqual(inspectProxyEnv(base, 'linux').missingLoopback, hosts.slice(1));
  assert.equal(
    buildTargetEnv({ ...proxy, NO_PROXY: 'corp,' }, null, 'linux').NO_PROXY,
    'corp,' + loopback
  );
  assert.equal(buildTargetEnv({ ...proxy, NO_PROXY: ', ,' }, null, 'linux').NO_PROXY, loopback);
});

test('POSIX flow overrides take precedence over inherited aliases, including empty strings', () => {
  const base = Object.freeze({ NO_PROXY: 'parent', no_proxy: '*' });
  for (const key of ['NO_PROXY', 'no_proxy']) {
    for (const value of ['child', '']) {
      const overrides = Object.freeze({ ...proxy, [key]: value });
      const expected = value ? 'child,' + loopback : loopback;
      const env = buildTargetEnv(base, overrides, 'linux');
      assert.deepEqual(env, { ...proxy, NO_PROXY: expected, no_proxy: expected });
    }
  }
  const both = { ...proxy, NO_PROXY: '*', no_proxy: 'child' };
  assert.deepEqual(buildTargetEnv(base, both, 'linux'), { ...both, no_proxy: 'child,' + loopback });
});

test('opt-out uses the effective env and leaves both POSIX aliases alone', () => {
  const base = { ...proxy, NO_PROXY: 'parent', no_proxy: 'lower' };
  const overrides = { COSPAN_LOOPBACK_NO_PROXY: '0', NO_PROXY: '' };
  const env = buildTargetEnv(base, overrides, 'linux');
  assert.deepEqual(env, { ...base, ...overrides });
  assert.equal(inspectProxyEnv(env, 'linux').optedOut, true);
  assert.equal(inspectProxyEnv(env, 'linux').needsHint, false);
  const enabled = buildTargetEnv(env, { COSPAN_LOOPBACK_NO_PROXY: undefined }, 'linux');
  assert.equal(enabled.NO_PROXY, 'lower,' + loopback);
  assert.ok(!Object.hasOwn(enabled, 'COSPAN_LOOPBACK_NO_PROXY'));
});

test('Windows consolidates all keys case-insensitively and emits only canonical NO_PROXY', () => {
  const base = Object.freeze({ ...proxy, Path: 'old', No_Proxy: 'corp', Temp: 'remove' });
  const merged = buildTargetEnv(base, { PATH: 'new', TEMP: undefined }, 'win32');
  assert.deepEqual(merged, { ...proxy, PATH: 'new', NO_PROXY: 'corp,' + loopback });
  assert.deepEqual(buildTargetEnv(merged, null, 'win32'), merged);
  for (const [key, value] of [
    ['NO_PROXY', 'child'],
    ['no_proxy', ''],
    ['No_Proxy', '*'],
  ]) {
    const env = buildTargetEnv({ ...base, NO_PROXY: 'other' }, { [key]: value }, 'win32');
    assert.deepEqual(env, {
      ...proxy,
      Path: 'old',
      Temp: 'remove',
      NO_PROXY: value === '*' ? '*' : value ? 'child,' + loopback : loopback,
    });
  }
  assert.deepEqual(buildTargetEnv(base, { https_proxy: undefined }, 'win32'), {
    Path: 'old',
    No_Proxy: 'corp',
    Temp: 'remove',
  });
});

test('Windows opt-out ignores key case and keeps the winning spelling when disabled', () => {
  const base = { ...proxy, cospan_loopback_no_proxy: '0', No_Proxy: 'corp' };
  assert.deepEqual(buildTargetEnv(base, null, 'win32'), base);
  assert.equal(inspectProxyEnv(base, 'win32').needsHint, false);
  assert.equal(inspectProxyEnv(base, 'linux').needsHint, true);
  const env = buildTargetEnv(base, { COSPAN_LOOPBACK_NO_PROXY: '1' }, 'win32');
  assert.deepEqual(env, { ...proxy, COSPAN_LOOPBACK_NO_PROXY: '1', NO_PROXY: 'corp,' + loopback });
  assert.equal(inspectProxyEnv({ ...proxy, No_Proxy: '*' }, 'win32').needsHint, false);
});

test('inspection reports gaps in either list without exposing credentials or tokens', () => {
  const base = { ...proxy, NO_PROXY: 'private,localhost,::1', no_proxy: '127.0.0.1,::1' };
  assert.deepEqual(inspectProxyEnv(Object.freeze(base), 'linux'), {
    activeProxy: true,
    missingLoopback: hosts.slice(0, 2),
    optedOut: false,
    needsHint: true,
  });
  for (const env of [
    { ...proxy, NO_PROXY: '*' },
    { ...proxy, no_proxy: loopback },
  ]) {
    assert.deepEqual(inspectProxyEnv(env, 'linux').missingLoopback, []);
    assert.equal(inspectProxyEnv(env, 'linux').needsHint, false);
  }
});

function proxyFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-proxy-'));
  t.after(() => rmTree(root));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd);
  const log = path.join(root, 'events.jsonl');
  const env = buildChildEnv(
    {
      ...proxy,
      NO_PROXY: 'corp',
      COSPAN_BIN,
      COSPAN_HOME: root,
      COSPAN_CONFIG_DIR: root,
      COSPAN_NO_UPDATE_CHECK: '1',
      FAKE_AGY_EVENT_LOG: log,
      ...Object.fromEntries(
        Object.entries(FAKE_FILES).map(([id, file]) => [id.toUpperCase() + '_BIN', file])
      ),
    },
    ['HTTP_PROXY', 'ALL_PROXY', 'COSPAN_LOOPBACK_NO_PROXY', 'COSPAN_CONFIG', 'COSPAN_FLOW_ID']
  );
  function run(args, overrides) {
    const result = runCospan(args, { cwd, env: { ...env, ...overrides } });
    assert.equal(result.code, 0, result.stderr || result.stdout);
    return result.stdout;
  }
  function spawns() {
    return fs
      .readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter(({ phase }) => phase === 'spawned')
      .map(({ NO_PROXY, no_proxy }) => [NO_PROXY, no_proxy]);
  }
  return { cwd, root, run, spawns };
}

test('ask and detached send normalize at spawn without persisting the parent env', (t) => {
  const { root, run, spawns } = proxyFixture(t);
  const args = ['--to', 'agy', '--prompt', 'check'];
  run(['ask', ...args]);
  const { job_id: id } = JSON.parse(run(['send', '--json', ...args]));
  run(['wait', id, '--timeout', '30s']);
  const expected = 'corp,' + loopback;
  assert.deepEqual(spawns(), [
    [expected, expected],
    [expected, expected],
  ]);

  const dir = path.join(root, 'trajectories');
  const spec = path.join(dir, fs.readdirSync(dir)[0], 'jobs', id + '.spec.json');
  assert.doesNotMatch(fs.readFileSync(spec, 'utf8'), /"HTTPS_PROXY"|"NO_PROXY"|proxy\.invalid/i);
});

test('flow step replaces inherited NO_PROXY before spawning the target', (t) => {
  const { cwd, run, spawns } = proxyFixture(t);
  const file = path.join(cwd, 'proxy.mjs');
  fs.writeFileSync(
    file,
    `
    import { agent } from 'cospan/flow';
    export default async ({ prompt }) => {
      const turn = await agent('agy').run(prompt, { env: { no_proxy: 'flow' } });
      return turn.text;
    };
  `
  );
  run(['flow', file, '--wait', '--prompt', 'check']);
  assert.deepEqual(spawns(), [['flow,' + loopback, 'flow,' + loopback]]);
});

test('doctor reports only missing hosts, normalizes ping and stays quiet when clean', (t) => {
  const { run, spawns } = proxyFixture(t);
  const doctor = ['doctor', '--offline'];
  const text = run(doctor);
  assert.match(text, /NO_PROXY is missing localhost, 127\.0\.0\.1, ::1/);
  assert.ok(text.includes('automatically exempts ' + loopback));
  assert.match(text, /COSPAN_LOOPBACK_NO_PROXY=0/);
  const json = run([...doctor, '--ping', '--json']);
  assert.doesNotMatch(text + json, /alice|secret|proxy\.invalid/);
  const report = JSON.parse(json);
  assert.deepEqual(report.proxy_env, {
    activeProxy: true,
    missingLoopback: hosts,
    optedOut: false,
    needsHint: true,
  });
  assert.equal(report.pings.agy.ok, true);
  assert.deepEqual(spawns(), [['corp,' + loopback, 'corp,' + loopback]]);
  const clean = { NO_PROXY: loopback };
  assert.doesNotMatch(run(doctor, clean), /NO_PROXY/);
  assert.equal(JSON.parse(run([...doctor, '--json'], clean)).proxy_env.needsHint, false);
});
