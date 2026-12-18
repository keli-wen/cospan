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
import { resolveGlobalTargetEnv } from '../../src/runtime/targets/env-config.mjs';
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
  const envLog = path.join(root, 'target-env.jsonl');
  const env = buildChildEnv(
    {
      ...proxy,
      NO_PROXY: 'corp',
      COSPAN_BIN,
      COSPAN_HOME: root,
      COSPAN_CONFIG_DIR: root,
      COSPAN_NO_UPDATE_CHECK: '1',
      FAKE_AGY_EVENT_LOG: log,
      FAKE_AGY_ENV_LOG: envLog,
      FAKE_AGY_REMOVE: 'inherited',
      FAKE_AGY_TAG: 'host',
      ...Object.fromEntries(
        Object.entries(FAKE_FILES).map(([id, file]) => [id.toUpperCase() + '_BIN', file])
      ),
    },
    [
      'HTTP_PROXY',
      'ALL_PROXY',
      'COSPAN_LOOPBACK_NO_PROXY',
      'COSPAN_CONFIG',
      'COSPAN_FLOW_ID',
      'COSPAN_PARENT_JOB_ID',
      'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
      'FAKE_AGY_REPLY',
    ]
  );
  function run(args, overrides) {
    const result = runCospan(args, { cwd, env: { ...env, ...overrides } });
    assert.equal(result.code, 0, result.stderr || result.stdout);
    return result.stdout;
  }
  function readEvents(file) {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    return lines.map((line) => JSON.parse(line));
  }
  function spawns() {
    return readEvents(log)
      .filter(({ phase }) => phase === 'spawned')
      .map(({ NO_PROXY, no_proxy }) => [NO_PROXY, no_proxy]);
  }
  function configure(config) {
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify(config));
  }
  return { cwd, root, run, spawns, events: () => readEvents(envLog), configure, env };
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
  const { cwd, run, spawns, events, configure } = proxyFixture(t);
  configure({
    env: {
      targets: { agy: { NO_PROXY: 'config', FAKE_AGY_TAG: 'config', FAKE_AGY_REMOVE: null } },
    },
  });
  const file = path.join(cwd, 'proxy.mjs');
  fs.writeFileSync(
    file,
    `
    import { agent } from 'cospan/flow';
    export default async ({ prompt }) => {
      const turn = await agent('agy').run(prompt, {
        env: { no_proxy: 'flow', FAKE_AGY_TAG: 'step', COSPAN_PARENT_JOB_ID: 'explicit' },
      });
      return turn.text;
    };
  `
  );
  run(['flow', file, '--wait', '--prompt', 'check']);
  assert.deepEqual(spawns(), [['flow,' + loopback, 'flow,' + loopback]]);
  const step = events().find((entry) => !entry.probe);
  assert.ok(step.flow);
  assert.equal(step.parent, 'explicit');
  assert.equal(step.tag, 'step');
  assert.equal(step.removed, undefined);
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

test('global layers preserve empty strings and literals, patch per key and yield to flow', () => {
  const layers = {
    defaultEnv: {
      shared: { EMPTY: 'fallback', A: 'shared', B: 'shared', C: '${HOME}' },
      targets: { agy: { A: 'target', B: 'target' }, codex: { OTHER: 'ignored' } },
    },
    env: {
      shared: { D: 'shared', E: 'shared', F: null, G: 'shared' },
      targets: { agy: { D: 'target', E: null, F: '', G: 'target' } },
    },
  };
  const base = Object.freeze({ EMPTY: '', B: 'host', D: 'host', PATH: 'keep', F: 'host' });
  const options = resolveGlobalTargetEnv(layers, 'agy');
  const child = buildTargetEnv(base, { G: 'flow' }, 'linux', options);
  assert.deepEqual(child, { ...base, A: 'target', C: '${HOME}', D: 'target', F: '', G: 'flow' });
  assert.equal(layers.env.targets.agy.E, null);
});

test('missing inherited values keep defaults while explicit unsets delete keys', () => {
  const base = { A: undefined, B: undefined, C: null, HTTPS_PROXY: undefined, no_proxy: null };
  const options = {
    defaultEnv: { A: 'shared', B: 'shared', C: 'shared', ...proxy, NO_PROXY: 'corp' },
    targetDefaultEnv: { B: 'target' },
  };
  for (const platform of ['linux', 'win32']) {
    const child = buildTargetEnv(base, null, platform, options);
    assert.equal(child.A, 'shared');
    assert.equal(child.B, 'target');
    assert.equal(child.C, 'shared');
    assert.equal(child.HTTPS_PROXY, proxy.HTTPS_PROXY);
    assert.equal(child.NO_PROXY, 'corp,' + loopback);
    const patch = { ...options, env: { A: null }, targetEnv: { B: null } };
    const unset = buildTargetEnv(base, { C: undefined }, platform, patch);
    for (const key of ['A', 'B', 'C']) assert.ok(!Object.hasOwn(unset, key));
  }
});

test('POSIX proxy defaults respect both spellings, including empty host values', () => {
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
    for (const alias of [key, key.toLowerCase()]) {
      const other = alias === key ? key.toLowerCase() : key;
      const options = { defaultEnv: { [alias]: 'fallback' } };
      for (const value of ['', 'host']) {
        const base = { [other]: value, COSPAN_LOOPBACK_NO_PROXY: '0' };
        assert.deepEqual(buildTargetEnv(base, null, 'linux', options), base);
      }
      options.targetDefaultEnv = { [other]: 'target' };
      const base = { COSPAN_LOOPBACK_NO_PROXY: '0' };
      assert.deepEqual(buildTargetEnv(base, null, 'linux', options), {
        ...base,
        [other]: 'target',
      });
    }
  }
});

test('only the final proxy settings trigger hygiene, with flow above explicit config', () => {
  const options = { defaultEnv: { ...proxy, NO_PROXY: 'fallback' } };
  const base = { no_proxy: 'host' };
  const child = buildTargetEnv(base, null, 'linux', options);
  assert.equal(child.NO_PROXY, 'host,' + loopback);
  assert.equal(child.no_proxy, child.NO_PROXY);
  options.env = { NO_PROXY: 'override' };
  assert.equal(buildTargetEnv(base, null, 'linux', options).no_proxy, 'override,' + loopback);
  const flow = buildTargetEnv(base, { no_proxy: 'flow' }, 'linux', options);
  assert.equal(flow.NO_PROXY, 'flow,' + loopback);
  assert.equal(flow.no_proxy, flow.NO_PROXY);
  options.targetEnv = { NO_PROXY: null };
  assert.equal(buildTargetEnv(base, null, 'linux', options).NO_PROXY, 'host,' + loopback);
  options.targetEnv.HTTPS_PROXY = null;
  assert.deepEqual(buildTargetEnv(base, null, 'linux', options), base);
  assert.equal(buildTargetEnv({}, null, 'linux', { env: proxy }).NO_PROXY, loopback);
});

test('win32 folds case across every layer and retains the winning spelling', () => {
  const options = {
    defaultEnv: { User: 'shared', Path: 'fallback', Foo: 'shared' },
    targetDefaultEnv: { USER: 'target', fOO: 'target' },
    env: { TEMP: 'shared', bar: 'shared', baz: 'shared' },
    targetEnv: { Temp: null, BAR: 'target', BAZ: 'target' },
  };
  const base = { path: '', uSer: 'host', temp: 'host', Bar: 'host' };
  const env = buildTargetEnv(base, { Baz: 'flow' }, 'win32', options);
  assert.deepEqual(env, { path: '', uSer: 'host', fOO: 'target', BAR: 'target', Baz: 'flow' });
});

test('invalid global keys and values fail without echoing values', () => {
  for (const field of ['defaultEnv', 'env']) {
    const invalid = [null, [], 'private', { shared: false }, { targets: [] }];
    invalid.push({ targets: { agy: null } }, { unexpected: 'private' });
    for (const key of ['', 'X=Y', 'X\0Y', 'COSPAN_HOME', 'cOsPaN_STARTUP_GATE']) {
      invalid.push({ shared: { [key]: 'private' } });
    }
    const values = [42, true, {}, ['private'], 'private\0'];
    if (field === 'defaultEnv') values.push(null);
    for (const value of values) invalid.push({ targets: { agy: { TEST: value } } });
    for (const block of invalid) {
      assert.throws(
        () => resolveGlobalTargetEnv({ [field]: block }, 'agy'),
        (err) => {
          assert.match(err.message, new RegExp(field));
          assert.doesNotMatch(err.message, /private/);
          return true;
        }
      );
    }
  }
});

test('ask, send, continue and restart read fresh global env without persisting it', (t) => {
  const { cwd, root, run, events, configure } = proxyFixture(t);
  const setTag = (tag) =>
    configure({
      defaultEnv: { targets: { agy: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'private-${HOME}' } } },
      env: {
        shared: { FAKE_AGY_TAG: 'private-shared', FAKE_AGY_REMOVE: null },
        targets: { agy: { FAKE_AGY_TAG: tag }, codex: { FAKE_AGY_TAG: 'private-other' } },
      },
    });
  fs.writeFileSync(
    path.join(cwd, 'cospan.config.json'),
    JSON.stringify({ env: { shared: { FAKE_AGY_TAG: 'untrusted' } } })
  );
  setTag('private-first');
  const args = ['--to', 'agy', '--prompt', 'check'];
  run(['ask', ...args]);
  const { job_id: id } = JSON.parse(run(['send', '--json', ...args]));
  run(['wait', id, '--timeout', '30s']);
  setTag('private-second');
  run(['continue', id, '--prompt', 'more', '--wait']);
  setTag('private-third');
  run(['restart', id, '--wait']);
  const calls = events().filter((entry) => !entry.probe);
  assert.deepEqual(
    calls.map((entry) => entry.tag),
    ['private-first', 'private-first', 'private-second', 'private-third']
  );
  for (const entry of calls) {
    assert.equal(entry.tokenStorage, 'private-${HOME}');
    assert.equal(entry.removed, undefined);
  }
  const dir = path.join(root, 'trajectories');
  const trajectory = path.join(dir, fs.readdirSync(dir)[0]);
  const jobs = path.join(trajectory, 'jobs');
  const specs = fs.readdirSync(jobs).filter((file) => file.endsWith('.spec.json'));
  assert.equal(specs.length, 3);
  const files = [path.join(trajectory, 'state.json'), ...specs.map((f) => path.join(jobs, f))];
  for (const file of files) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /private-|FAKE_AGY_TAG|AGY_CLI_FORCE/);
  }
});

test('config and doctor warn about ignored layers, preserving only safe global provenance', (t) => {
  const { root, cwd, run, configure } = proxyFixture(t);
  configure({
    defaultEnv: { shared: { A: 'secret-a' }, targets: { agy: { B: 'secret-b' } } },
    env: { shared: { C: 'secret-c' }, targets: { agy: { D: 'secret-d', E: null, F: '' } } },
  });
  const explicit = path.join(root, 'explicit.json');
  const trajectory = JSON.parse(run(['config', '--json'])).trajectory_dir;
  const workspace = path.join(cwd, '.cospan', 'config.json');
  for (const file of [explicit, path.join(trajectory, 'config.json'), workspace]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        defaultEnv: { shared: { A: 'secret-ignored' } },
        env: { shared: { COSPAN_STARTUP_GATE: 0, UNTRUSTED: 'secret-ignored' } },
        permissions: 'restricted',
      })
    );
  }
  const args = ['--config', explicit];
  const json = run(['config', '--json', ...args]);
  const result = JSON.parse(json);
  const text = run(['config'], { COSPAN_CONFIG: explicit });
  const doctor = run(['doctor', '--offline', ...args]);
  const report = run(['doctor', '--offline', '--json'], { COSPAN_CONFIG: explicit });
  assert.doesNotMatch(text + json + doctor + report, /secret-|UNTRUSTED|COSPAN_STARTUP_GATE/);
  assert.match(text, /env.targets.agy.E = null/);
  assert.match(text, /defaultEnv.shared.A = "\[REDACTED\]"/);
  assert.match(doctor, /env.targets.agy.D/);
  assert.equal(result.effective_config.permissions, 'restricted');
  const redacted = '[REDACTED]';
  assert.deepEqual(result.effective_config.defaultEnv, {
    shared: { A: redacted },
    targets: { agy: { B: redacted } },
  });
  assert.deepEqual(result.effective_config.env, {
    shared: { C: redacted },
    targets: { agy: { D: redacted, E: null, F: redacted } },
  });
  const global = result.sources.find((source) => source.scope === 'global');
  assert.deepEqual(JSON.parse(report).env_keys, global.keys);
  assert.equal(global.keys.length, 6);
  for (const key of global.keys) {
    assert.deepEqual(result.overrides[key], {
      value: key.endsWith('.E') ? null : redacted,
      scope: 'global',
      source: global.path,
    });
  }
  assert.deepEqual(JSON.parse(report).warnings, result.warnings);
  assert.equal(result.warnings.length, 6);
  for (const scope of ['trajectory', 'workspace', 'explicit']) {
    const ignored = result.warnings.filter((warning) => warning.scope === scope);
    assert.deepEqual(
      ignored.map(({ key }) => key),
      ['defaultEnv', 'env']
    );
    for (const { message, source } of ignored) {
      assert.ok(text.includes(message) && doctor.includes(message));
      assert.ok(source);
    }
  }
});

test('legacy global env is ignored even when the new global file is absent', (t) => {
  const { root, run } = proxyFixture(t);
  const dir = path.join(root, '.config', 'cospan');
  fs.mkdirSync(dir, { recursive: true });
  const legacy = { defaultEnv: { shared: { X: 'secret-legacy' } }, env: null };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(legacy));
  const json = run(['config', '--json'], {
    HOME: root,
    USERPROFILE: root,
    COSPAN_HOME: undefined,
    COSPAN_CONFIG_DIR: undefined,
  });
  assert.doesNotMatch(json, /secret-legacy/);
  const { warnings, effective_config: config } = JSON.parse(json);
  assert.equal(config.env, undefined);
  assert.equal(config.defaultEnv, undefined);
  assert.deepEqual(
    warnings.map((warning) => warning.scope),
    ['legacy_global', 'legacy_global']
  );
});

test('doctor inspects configured proxies before hygiene and injects only into ping', (t) => {
  const { run, events, configure } = proxyFixture(t);
  configure({
    defaultEnv: { targets: { agy: { ...proxy, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'secret-mode' } } },
    env: { targets: { agy: { FAKE_AGY_TAG: 'secret-ping', FAKE_AGY_REPLY: '  secret-echo  ' } } },
  });
  const clean = { HTTPS_PROXY: undefined };
  const text = run(['doctor', '--offline'], clean);
  const json = run(['doctor', '--check', '--offline', '--ping', '--json'], clean);
  assert.match(text, /NO_PROXY is missing localhost/);
  assert.doesNotMatch(text + json, /alice|secret|proxy\.invalid/);
  const report = JSON.parse(json);
  assert.equal(report.proxy_env.needsHint, true);
  assert.equal(report.pings.agy.ok, true);
  assert.equal(report.pings.agy.reply, '[REDACTED]');
  const calls = events();
  const probes = calls.filter((entry) => entry.probe);
  assert.ok(probes.some((entry) => entry.probe === '--version'));
  assert.ok(probes.some((entry) => entry.probe === '--help'));
  for (const probe of probes) {
    assert.equal(probe.tag, 'host');
    assert.equal(probe.tokenStorage, undefined);
    assert.equal(probe.noProxy, 'corp');
  }
  const ping = calls.find((entry) => !entry.probe);
  assert.equal(ping.tag, 'secret-ping');
  assert.equal(ping.tokenStorage, 'secret-mode');
  assert.equal(ping.noProxy, 'corp,' + loopback);
  configure({ env: { shared: { NO_PROXY: '*' } } });
  assert.equal(JSON.parse(run(['doctor', '--offline', '--json'])).proxy_env.needsHint, false);
  configure({ env: { shared: { HTTPS_PROXY: null } } });
  assert.equal(JSON.parse(run(['doctor', '--offline', '--json'])).proxy_env.activeProxy, false);
});

test('invalid global env stops execution without disclosing values', (t) => {
  const { configure, cwd, env } = proxyFixture(t);
  configure({ env: { targets: { agy: { cospan_STARTUP_GATE: 'private-value' } } } });
  const result = runCospan(['ask', '--to', 'agy', '--prompt', 'check'], { cwd, env });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /cospan_STARTUP_GATE/);
  assert.doesNotMatch(result.stderr + result.stdout, /private-value/);
  assert.equal(fs.existsSync(env.FAKE_AGY_ENV_LOG), false);
});

test('doctor ping keeps exit code 1 and scrubs overlapping secrets inline', (t) => {
  const { configure, run } = proxyFixture(t);
  configure({
    defaultEnv: { targets: { agy: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' } } },
    env: { targets: { agy: { TOKEN: 'private', OTHER_TOKEN: 'private-long' } } },
  });
  const args = ['doctor', '--offline', '--ping', '--json'];
  const failure = run(args, {
    FAKE_AGY_FAIL: '1',
    FAKE_AGY_REPLY: 'exited with code 1 using private-long, private and private-long',
  });
  assert.equal(
    JSON.parse(failure).pings.agy.error,
    'exited with code 1 using [REDACTED], [REDACTED] and [REDACTED]'
  );
  const success = run(args, { FAKE_AGY_REPLY: ' '.repeat(90) + '1 reply from private-long  ' });
  assert.equal(JSON.parse(success).pings.agy.reply, '1 reply from [REDACTED]');
});

for (const mode of ['stderr', 'progress', 'escaped', 'unicode', 'slash', 'nested']) {
  test(`doctor ping preserves safe stderr and exit codes with ${mode} output`, (t) => {
    const { configure, run } = proxyFixture(t);
    const tag = 'sensitive-"prefix"\\line\n' + 'x'.repeat(600) + '-sensitive-suffix';
    const agy = mode === 'slash' ? { ...proxy, NO_PROXY: 'proxy.invalid' } : { FAKE_AGY_TAG: tag };
    configure({ env: { targets: { agy } } });
    const args = ['doctor', '--offline', '--ping'];
    const env = { FAKE_AGY_FAIL: mode };
    const json = run([...args, '--json'], env);
    const text = run(args, env);
    assert.doesNotMatch(json + text, /alice|secret|sensitive|x{10}/);
    const ping = JSON.parse(json).pings.agy;
    assert.equal(ping.exit_code, 17);
    const expected = ['slash', 'unicode', 'nested'].includes(mode)
      ? '[REDACTED]'
      : 'Rejected tag: [REDACTED]';
    assert.ok(ping.error.includes(expected) && text.includes(expected));
    assert.match(text, /exit(?:ed with)? code 17/);
  });
}
