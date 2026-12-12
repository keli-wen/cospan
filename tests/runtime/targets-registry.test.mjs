import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInstall } from '../../src/hosts/install/installer.mjs';
import {
  buildSpawnCommand,
  loadTargets,
  resolveTarget,
  saveTargets,
} from '../../src/runtime/targets/registry.mjs';
import { FAKE_FILES, rmTree, runCospan, buildChildEnv } from '../helpers/windows.mjs';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-targets-'));
  t.after(() => rmTree(dir));
  return dir;
}

function writeFile(file, content = 'fake binary\n') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  if (process.platform !== 'win32') fs.chmodSync(file, 0o755);
  return file;
}

function withEnv(overrides, fn) {
  const before = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    before.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('target memory tolerates malformed JSON and failed atomic replacement', (t) => {
  const home = tempDir(t);
  const file = path.join(home, 'targets.json');
  withEnv({ COSPAN_HOME: home }, () => {
    assert.deepEqual(loadTargets(), {});
    for (const invalid of ['{broken', '{"targets":[]}', 'null', '{}']) {
      fs.writeFileSync(file, invalid);
      assert.equal(loadTargets(), null);
    }
    const targets = { codex: { binary: 'codex.exe' } };
    assert.equal(saveTargets(targets), file);
    assert.deepEqual(loadTargets(), targets);
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).updated_at);
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    assert.equal(loadTargets(), null);
    assert.equal(saveTargets(targets), null);
    assert.deepEqual(fs.readdirSync(home), ['targets.json']);
  });
});

test('env > explicit pin > first PATH match > standard CLI > desktop > remembered', (t) => {
  const home = tempDir(t);
  const first = writeFile(path.join(home, 'first', 'codex.cmd'));
  const second = writeFile(path.join(home, 'second', 'codex.exe'));
  const saved = writeFile(path.join(home, 'custom', 'codex.exe'));
  const cli = writeFile(path.join(home, '.local', 'bin', 'codex.exe'));
  const desktop = writeFile(path.join(home, 'Programs', 'Codex', 'bin', 'codex.exe'));
  const missing = path.join(home, 'missing.exe');
  const env = {
    USERPROFILE: home,
    LOCALAPPDATA: home,
    Path: [first, second].map((f) => path.dirname(f)).join(';'),
  };
  const check = (binary, selection) =>
    assert.deepEqual(resolveTarget('codex', { env, platform: 'win32' }), { binary, selection });
  withEnv({ COSPAN_HOME: home }, () => {
    saveTargets({ codex: { binary: saved, pinned: true } });
    env.CODEX_BIN = missing;
    check(missing, 'env');
    delete env.CODEX_BIN;
    check(saved, 'pinned');
    saveTargets({ codex: { binary: missing, pinned: true } });
    check(first, 'path');
    const previous = { codex: { binary: saved, version: '99.0.0' } };
    saveTargets(previous);
    check(first, 'path');
    env.Path = '';
    check(cli, 'fallback');
    fs.unlinkSync(cli);
    check(desktop, 'fallback');
    fs.unlinkSync(desktop);
    check(saved, 'remembered');
    fs.unlinkSync(saved);
    check(null, null);
    assert.deepEqual(loadTargets(), previous);
  });
});

test(
  'POSIX skips non-executables and does not probe or persist PATH matches',
  { skip: process.platform === 'win32' },
  (t) => {
    const home = tempDir(t);
    const blocked = writeFile(path.join(home, 'one', 'codex'));
    fs.chmodSync(blocked, 0o644);
    const binary = writeFile(
      path.join(home, 'two', 'codex'),
      "#!/bin/sh\n/usr/bin/touch '" + path.join(home, 'probed') + "'\n"
    );
    const env = { PATH: [path.dirname(blocked), path.dirname(binary)].join(':') };
    withEnv({ COSPAN_HOME: home }, () => {
      assert.deepEqual(resolveTarget('codex', { env }), { binary, selection: 'path' });
      assert.deepEqual(fs.readdirSync(home).sort(), ['one', 'two']);
    });
  }
);

test('Windows skips empty quoted directories and shell shims before a usable .cmd', (t) => {
  const home = tempDir(t);
  const bin = path.join(home, 'Program Files', 'bin');
  writeFile(path.join(home, 'codex.cmd'));
  writeFile(path.join(home, 'shell', 'codex'), '#!/bin/sh');
  writeFile(path.join(bin, 'codex'), '#!/bin/sh');
  const binary = writeFile(path.join(bin, 'codex.cmd'));
  const env = { path: '"";shell;  "' + bin + '"  ', UserProfile: home };
  const cwd = process.cwd();
  try {
    process.chdir(home);
    withEnv({ COSPAN_HOME: home }, () => {
      const resolve = () => resolveTarget('codex', { env, platform: 'win32' });
      assert.deepEqual(resolve(), { binary, selection: 'path' });
      env.codex_bin = 'override.exe';
      assert.deepEqual(resolve(), { binary: 'override.exe', selection: 'env' });
    });
  } finally {
    process.chdir(cwd);
  }
});

test('Windows shim unwrapping accepts %~dp0 without a trailing percent', (t) => {
  const home = tempDir(t);
  const script = writeFile(path.join(home, 'cli.js'));
  const shim = writeFile(path.join(home, 'codex.cmd'), '@node "%~dp0cli.js" %*\r\n');
  const launch = buildSpawnCommand(shim, ['--version'], 'win32');
  assert.equal(launch.cmd, process.execPath);
  assert.deepEqual(launch.args, [script, '--version']);
});

test('install remembers discoveries, preserves pins and drops removed unpinned binaries', (t) => {
  const home = tempDir(t);
  const missing = path.join(home, 'missing.exe');
  const env = {
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_AGY_PLUGINS_DIR: path.join(home, 'plugins'),
    AGY_BIN: FAKE_FILES.agy,
    CODEX_BIN: FAKE_FILES.codex,
    CLAUDE_BIN: FAKE_FILES.claude,
    GROK_BIN: FAKE_FILES.grok,
    DSH_BIN: FAKE_FILES.dsh,
  };
  withEnv(env, () => {
    const file = path.join(home, 'targets.json');
    const brokenPin = '{"targets":{"codex":{"pinned":true,}}}';
    fs.writeFileSync(file, brokenPin);
    assert.equal(runInstall({ host: 'agy' }).targetsPath, null);
    assert.equal(fs.readFileSync(file, 'utf8'), brokenPin);
    fs.unlinkSync(file);
    runInstall({ host: 'agy' });
    const targets = loadTargets();
    assert.equal(targets.agy.binary, FAKE_FILES.agy);
    assert.equal(Object.hasOwn(targets.agy, 'pinned'), false);
    targets.agy.pinned = true;
    targets.codex = { binary: missing, pinned: true };
    targets.grok = { binary: missing };
    const broken = writeFile(path.join(home, 'broken.mjs'), 'process.exit(1)');
    targets.claude = { binary: broken, version: '1.2.3' };
    saveTargets(targets);
    withEnv({ GROK_BIN: missing, DSH_BIN: missing, CLAUDE_BIN: broken }, () =>
      runInstall({ host: 'agy' })
    );
    const saved = loadTargets();
    assert.deepEqual(saved.agy, targets.agy);
    assert.deepEqual(saved.codex, targets.codex);
    assert.equal(saved.grok, undefined);
    assert.deepEqual(saved.dsh, targets.dsh);
    assert.equal(saved.claude.version, '1.2.3');
  });
  delete env.AGY_BIN;
  const result = runCospan(['doctor', '--offline'], {
    cwd: home,
    env: buildChildEnv(env, ['AGY_BIN']),
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /agy\s+.*\[pinned\]/);
  assert.match(result.stdout, /codex\s+.*\[env\]/);
});
