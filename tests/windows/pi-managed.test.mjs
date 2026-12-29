import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pidAlive } from '../../src/runtime/jobs/store.mjs';
import {
  buildSpawnCommand,
  resolveTarget,
  saveTargets,
} from '../../src/runtime/targets/registry.mjs';
import {
  buildChildEnv,
  FAKE_FILES,
  makeTempGitRepo,
  rmTree,
  runCospan,
  TARGET_BIN_ENV_VARS,
  WIN_ONLY,
  writeNpmCmdShim,
} from '../helpers/windows.mjs';

function managedShim({ standalone = false } = {}) {
  return [
    '@ECHO off',
    'SETLOCAL',
    'SET "node=node"',
    ...(standalone
      ? [
          'IF EXIST "%LOCALAPPDATA%\\pi-node\\current\\node.exe" ' +
            'SET "node=%LOCALAPPDATA%\\pi-node\\current\\node.exe"',
        ]
      : []),
    '"%node%" "%~dp0pi-launcher.js" %*',
    'SET "pi_exit_code=%ERRORLEVEL%"',
    'IF "%pi_exit_code%"=="9009" (',
    '  IF "%node%"=="node" (',
    '    "%SystemRoot%\\System32\\where.exe" /Q node',
    '    IF ERRORLEVEL 1 GOTO node_missing',
    '  ) ELSE IF NOT EXIST "%node%" GOTO node_missing',
    ')',
    'EXIT /B %pi_exit_code%',
    ':node_missing',
    'ECHO Pi could not find Node.js. Install Node.js 22.19.0 or newer, ' +
      'or rerun the installer at https://pi.dev. 1>&2',
    'EXIT /B %pi_exit_code%',
    '',
  ].join('\r\n');
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-win-pi-'));
  t.after(() => rmTree(root));
  const agentDir = path.join(root, 'managed agent');
  const bin = path.join(agentDir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const managed = path.join(bin, 'pi.cmd');
  const launcher = path.join(bin, 'pi-launcher.js');
  fs.writeFileSync(managed, managedShim());
  // Like the official launcher, keep a parent Node process with the CLI as its child.
  fs.writeFileSync(
    launcher,
    [
      "const { spawnSync } = require('node:child_process');",
      'const cli = ' + JSON.stringify(FAKE_FILES.pi) + ';',
      'const child = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {',
      "  stdio: 'inherit', windowsHide: true,",
      '});',
      'if (child.error) throw child.error;',
      'process.exitCode = child.status ?? 1;',
    ].join('\n')
  );
  return { root, agentDir, managed, launcher };
}

test(
  'Windows Pi cmd shims forward hostile and >8192-character argv directly to Node',
  WIN_ONLY,
  (t) => {
    const { root, managed, launcher } = fixture(t);
    const npmBin = path.join(root, 'npm global');
    fs.mkdirSync(npmBin);
    const entry = path.join(npmBin, 'fake-pi.mjs');
    fs.copyFileSync(FAKE_FILES.pi, entry);
    const npm = writeNpmCmdShim(npmBin, 'pi', 'fake-pi.mjs');
    const value = ' spaces "doubled" & | %OS% ^ \\tail\\ ';
    const args = ['--print-argv', value, 'long-prefix ' + 'x'.repeat(10_000) + value, ''];
    const env = buildChildEnv({ PATH: '', LOCALAPPDATA: root });

    for (const [shim, script] of [
      [npm, entry],
      [managed, launcher],
    ]) {
      const command = buildSpawnCommand(shim, args, 'win32', env);
      assert.deepEqual(command, {
        cmd: process.execPath,
        args: [script, ...args],
        windowsVerbatimArguments: false,
      });
      const child = spawnSync(command.cmd, command.args, {
        env,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(child.status, 0, child.stderr);
      assert.deepEqual(JSON.parse(child.stdout), args.slice(1));
    }
  }
);

test('Windows npm Pi shim prefers its sibling Node, then PATH and the running Node', (t) => {
  const { root, agentDir } = fixture(t);
  const entry = path.join(agentDir, 'fake-pi.mjs');
  fs.copyFileSync(FAKE_FILES.pi, entry);
  const npm = writeNpmCmdShim(agentDir, 'pi', 'fake-pi.mjs');
  const sibling = path.join(agentDir, 'node.exe');
  const pathNode = path.join(root, 'node.exe');
  fs.writeFileSync(sibling, '');
  fs.writeFileSync(pathNode, '');
  const command = (env) => buildSpawnCommand(npm, ['--version'], 'win32', env);
  assert.deepEqual(command({ PATH: root }), {
    cmd: sibling,
    args: [entry, '--version'],
    windowsVerbatimArguments: false,
  });
  fs.unlinkSync(sibling);
  assert.equal(command({ PATH: root }).cmd, pathNode);
  assert.equal(command({ PATH: '' }).cmd, process.execPath);
});

test('An incomplete managed Pi shim cannot shadow npm discovery', (t) => {
  const { root, agentDir, managed, launcher } = fixture(t);
  const previousHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = path.join(root, 'cospan-home');
  t.after(() => {
    if (previousHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = previousHome;
  });
  const npmDir = path.join(root, 'npm');
  fs.mkdirSync(npmDir);
  fs.copyFileSync(FAKE_FILES.pi, path.join(npmDir, 'fake-pi.mjs'));
  const npm = writeNpmCmdShim(npmDir, 'pi', 'fake-pi.mjs');
  const env = { USERPROFILE: root, APPDATA: root, PI_CODING_AGENT_DIR: agentDir, PATH: '' };
  const discover = (overrides = {}) =>
    resolveTarget('pi', { platform: 'win32', env: { ...env, ...overrides } });

  assert.deepEqual(discover(), { binary: managed, selection: 'fallback' });
  fs.unlinkSync(launcher);
  assert.deepEqual(discover(), { binary: npm, selection: 'fallback' });
  assert.deepEqual(discover({ PATH: path.dirname(managed) + ';' + npmDir }), {
    binary: npm,
    selection: 'path',
  });
  assert.deepEqual(discover({ PI_BIN: managed }), { binary: managed, selection: 'env' });
  assert.ok(saveTargets({ pi: { binary: managed, pinned: true } }));
  assert.deepEqual(discover(), { binary: managed, selection: 'pinned' });
  assert.ok(saveTargets({ pi: { binary: managed, pinned: false } }));
  fs.unlinkSync(npm);
  assert.deepEqual(discover(), { binary: null, selection: null });
});

test('Windows managed Pi shim recognizes standalone Node and falls back for changed shims', (t) => {
  const { root, managed, launcher } = fixture(t);
  const standalone = path.join(root, 'pi-node', 'current', 'node.exe');
  fs.mkdirSync(path.dirname(standalone), { recursive: true });
  fs.writeFileSync(standalone, '');
  fs.writeFileSync(managed, managedShim({ standalone: true }));
  const args = ['--version'];
  const env = { LocalAppData: root, Path: '' };
  const relativeShim = path.relative(process.cwd(), managed);
  assert.deepEqual(buildSpawnCommand(relativeShim, args, 'win32', env), {
    cmd: standalone,
    args: [launcher, ...args],
    windowsVerbatimArguments: false,
  });
  fs.unlinkSync(standalone);
  fs.writeFileSync(path.join(root, 'node.cmd'), '');
  env.Path = root;
  assert.equal(buildSpawnCommand(managed, args, 'win32', env).cmd, process.execPath);
  const pathNode = path.join(root, 'node.exe');
  fs.writeFileSync(pathNode, '');
  assert.equal(buildSpawnCommand(managed, args, 'win32', env).cmd, pathNode);
  const assertFallback = () => {
    const command = buildSpawnCommand(managed, args, 'win32', env);
    assert.equal(command.cmd, process.env.ComSpec || 'cmd.exe');
    assert.deepEqual(command.args.slice(0, 3), ['/d', '/s', '/c']);
  };
  fs.appendFileSync(managed, 'CALL extra-setup\r\n');
  assertFallback();
  fs.writeFileSync(managed, managedShim());
  fs.unlinkSync(launcher);
  assertFallback();
});

test(
  'Windows managed Pi resolves without PATH and cancel reaps the launcher and CLI',
  WIN_ONLY,
  async (t) => {
    const { root, agentDir, managed } = fixture(t);
    const cwd = makeTempGitRepo(root);
    const pidFile = path.join(root, 'pids.json');
    const system = process.env.SystemRoot || 'C:\\Windows';
    const config = path.join(root, 'cospan');
    const env = buildChildEnv(
      {
        APPDATA: path.join(root, 'roaming'),
        LOCALAPPDATA: path.join(root, 'appdata'),
        USERPROFILE: root,
        COSPAN_HOME: config,
        COSPAN_CONFIG_DIR: config,
        PI_CODING_AGENT_DIR: agentDir,
        ComSpec: path.join(root, 'missing-cmd.exe'),
        PATH: path.join(system, 'System32'),
      },
      [...TARGET_BIN_ENV_VARS, 'NPM_CONFIG_PREFIX']
    );
    const opts = { cwd, env };
    const doctor = runCospan(['doctor', '--check', '--offline', '--json'], opts);
    assert.equal(doctor.code, 0, doctor.stderr || doctor.stdout);
    const { targets, contracts } = JSON.parse(doctor.stdout);
    assert.equal(targets.pi.binary, managed);
    assert.equal(targets.pi.selection, 'fallback');
    assert.equal(contracts.pi.ok, true);

    const send = runCospan(['send', '--to', 'pi', '--json', '--prompt', 'Cancel Pi'], {
      ...opts,
      env: { ...env, FAKE_PI_PID_FILE: pidFile },
    });
    assert.equal(send.code, 0, send.stderr);
    const { job_id: id } = JSON.parse(send.stdout);
    t.after(() => {
      // On a failed assertion, use the same scoped cancellation path to clean up.
      runCospan(['cancel', id], opts);
    });
    for (let attempt = 0; attempt < 100 && !fs.existsSync(pidFile); attempt++) await sleep(50);
    assert.ok(fs.existsSync(pidFile), 'Pi CLI did not start');
    const { pid, parent } = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(pid > 0 && parent > 0 && pid !== parent);
    assert.ok(
      pidAlive(pid) && pidAlive(parent),
      'Pi launcher and child must be live before cancel'
    );

    const cancel = runCospan(['cancel', id], opts);
    assert.equal(cancel.code, 0, cancel.stderr);
    const wait = runCospan(['wait', id, '--timeout', '10s'], opts);
    assert.equal(wait.code, 4, wait.stderr + wait.stdout);
    assert.match(wait.stdout, /status=canceled/);
    for (let attempt = 0; attempt < 100 && (pidAlive(pid) || pidAlive(parent)); attempt++) {
      await sleep(50);
    }
    assert.equal(pidAlive(pid), false, 'Pi CLI remained running');
    assert.equal(pidAlive(parent), false, 'Pi launcher remained running');
  }
);
