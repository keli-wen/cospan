import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { installForCodexHost } from '../../src/hosts/install/installer.mjs';
import { buildSpawnCommand } from '../../src/runtime/targets/registry.mjs';
import {
  buildChildEnv,
  createCmdShimFixture,
  FAKE_FILES,
  MCP_SERVER,
  rmTree,
  ROOT_DIR,
  runCospan,
  TARGET_BIN_ENV_VARS,
  WIN_ONLY,
  writeNpmCmdShim,
} from '../helpers/windows.mjs';

test(
  'win32 .cmd shims: doctor --check discovers all 5 targets, versions, and contracts',
  WIN_ONLY,
  () => {
    const fx = createCmdShimFixture('cospan-win-doc-');
    try {
      const docRes = runCospan(['doctor', '--check', '--offline', '--json'], {
        cwd: fx.repo,
        env: fx.env,
      });
      assert.equal(docRes.code, 0, `doctor stderr=${docRes.stderr}\nstdout=${docRes.stdout}`);
      const parsed = JSON.parse(docRes.stdout);
      assert.equal(parsed.contracts_ok, true, JSON.stringify(parsed.contracts, null, 2));
      for (const id of ['agy', 'codex', 'claude', 'dsh', 'grok']) {
        assert.equal(parsed.targets[id].installed, true, `${id} should be discovered`);
        assert.match(parsed.targets[id].binary, /\.cmd$/i, `${id} should resolve to .cmd shim`);
        assert.ok(parsed.targets[id].version, `${id} version probe should succeed via .cmd shim`);
        assert.equal(parsed.contracts[id]?.ok, true, `${id} --help contract probe should succeed`);
      }
    } finally {
      rmTree(fx.root);
    }
  }
);

test(
  'win32 .cmd shims: ask and send+wait preserve cmd.exe-hostile prompts on codex and agy',
  WIN_ONLY,
  () => {
    const fx = createCmdShimFixture('cospan-win-cmd-');
    try {
      const askRes = runCospan(['ask', '--to', 'codex', '--prompt', 'hello via cmd'], {
        cwd: fx.repo,
        env: fx.env,
      });
      assert.equal(askRes.code, 0, `ask failed: ${askRes.stderr}\n${askRes.stdout}`);
      assert.match(askRes.stdout, /codex_model=/);
      assert.match(askRes.stdout, /hello via cmd/);

      const hostilePrompt = [
        'Line 1: "double quotes" & ampersand | pipe',
        'Line 2: literal %OS% must stay unexpanded',
        'Line 3: trailing sentinel END_HOSTILE',
      ].join('\n');

      for (const target of ['codex', 'agy']) {
        const sendRes = runCospan(['send', '--to', target, '--raw', '--stdin', '--json'], {
          cwd: fx.repo,
          env: fx.env,
          input: hostilePrompt,
        });
        assert.equal(sendRes.code, 0, `${target} send failed: ${sendRes.stderr}`);
        const { job_id: jobId } = JSON.parse(sendRes.stdout);

        const waitRes = runCospan(['wait', jobId, '--timeout', '30s'], {
          cwd: fx.repo,
          env: fx.env,
        });
        assert.equal(
          waitRes.code,
          0,
          `${target} wait failed (code ${waitRes.code}):\n${waitRes.stdout}\n${waitRes.stderr}`
        );
        assert.ok(waitRes.stdout.includes('Line 1: "double quotes" & ampersand | pipe'));
        assert.ok(waitRes.stdout.includes('Line 2: literal %OS% must stay unexpanded'));
        assert.ok(waitRes.stdout.includes('Line 3: trailing sentinel END_HOSTILE'));
        assert.ok(
          !waitRes.stdout.includes('Windows_NT'),
          `${target} must not expand %OS% via cmd.exe`
        );
      }
    } finally {
      rmTree(fx.root);
    }
  }
);

test(
  'win32 .cmd shims: installForCodexHost registers marketplace via codex.cmd without EINVAL',
  WIN_ONLY,
  () => {
    const fx = createCmdShimFixture('cospan-win-reg-');
    try {
      const codexPkgRoot = path.join(fx.root, 'codex-pkg');
      const marketRoot = path.join(fx.root, 'codex-market');
      fs.mkdirSync(path.join(codexPkgRoot, 'src', 'mcp'), { recursive: true });
      fs.copyFileSync(MCP_SERVER, path.join(codexPkgRoot, 'src', 'mcp', 'cospan-mcp.mjs'));

      const discovered = {
        codex: {
          id: 'codex',
          installed: true,
          binary: fx.shims.codex,
          version: '0.167.2-fake',
          phase: 1,
          driverReady: true,
        },
      };
      const res = installForCodexHost({
        discovered,
        registerWithCodexCli: true,
        packageRoot: codexPkgRoot,
        marketplaceRoot: marketRoot,
      });
      assert.equal(res.registration.attempted, true);
      assert.equal(res.registration.ok, true, JSON.stringify(res.registration, null, 2));
    } finally {
      rmTree(fx.root);
    }
  }
);

test(
  'win32 fallback discovery: discoverAllTargets finds %APPDATA%\\npm and .local\\bin shims',
  WIN_ONLY,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-win-fallback-'));
    try {
      const profile = path.join(root, 'profile');
      const appData = path.join(profile, 'AppData', 'Roaming');
      const localAppData = path.join(profile, 'AppData', 'Local');
      const npmBin = path.join(appData, 'npm');
      const localBin = path.join(profile, '.local', 'bin');
      const home = path.join(root, 'cospan-home');

      for (const d of [npmBin, localBin, localAppData, home]) {
        fs.mkdirSync(path.join(d, 'scripts'), { recursive: true });
      }
      fs.copyFileSync(FAKE_FILES.codex, path.join(npmBin, 'scripts', 'fake-codex.mjs'));
      fs.copyFileSync(FAKE_FILES.claude, path.join(localBin, 'scripts', 'fake-claude.mjs'));
      const codexShim = writeNpmCmdShim(npmBin, 'codex', 'scripts\\fake-codex.mjs');
      const claudeShim = writeNpmCmdShim(localBin, 'claude', 'scripts\\fake-claude.mjs');

      const sysRoot = process.env.SystemRoot || 'C:\\Windows';
      const targetsUrl = pathToFileURL(
        path.join(ROOT_DIR, 'src', 'runtime', 'targets', 'registry.mjs')
      ).href;
      const probeScript =
        `import { discoverAllTargets } from ${JSON.stringify(targetsUrl)};` +
        'process.stdout.write(JSON.stringify(discoverAllTargets()));';

      const env = buildChildEnv(
        {
          USERPROFILE: profile,
          HOME: profile,
          APPDATA: appData,
          LOCALAPPDATA: localAppData,
          COSPAN_HOME: home,
          COSPAN_CONFIG_DIR: home,
          PATH: `${sysRoot}\\System32;${sysRoot}`,
        },
        [...TARGET_BIN_ENV_VARS, 'HOMEDRIVE', 'HOMEPATH']
      );
      const res = spawnSync(process.execPath, ['--input-type=module', '-e', probeScript], {
        env,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(res.status, 0, res.stderr);
      const discovered = JSON.parse(res.stdout);
      assert.equal(discovered.codex.installed, true, JSON.stringify(discovered.codex));
      assert.equal(path.resolve(discovered.codex.binary), path.resolve(codexShim));
      assert.equal(discovered.claude.installed, true, JSON.stringify(discovered.claude));
      assert.equal(path.resolve(discovered.claude.binary), path.resolve(claudeShim));
    } finally {
      rmTree(root);
    }
  }
);

test('buildSpawnCommand unwraps Node .cmd shims with or without script extensions', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-shim-node-'));
  t.after(() => rmTree(root));
  const binDir = path.join(root, 'bin');
  const pkgDir = path.join(root, 'my cli');
  fs.mkdirSync(binDir);
  fs.mkdirSync(pkgDir);

  const cases = [];
  for (const suffix of ['', '.mjs', '.cjs', '.js']) {
    const name = `tool${suffix}`;
    const script = path.join(pkgDir, name);
    fs.writeFileSync(script, suffix ? 'process.exit(0);\n' : '#!/usr/bin/env node\n');
    const shim = writeNpmCmdShim(binDir, name, `..\\my cli\\${name}`);
    cases.push([shim, script]);
  }

  const splitScript = path.join(pkgDir, 'split tool');
  const directScript = path.join(binDir, 'launcher');
  fs.writeFileSync(splitScript, '#!/usr/bin/env -S node\n');
  fs.writeFileSync(directScript, '#!/usr/local/bin/node\n');
  const flags = ['--no-warnings', '--expose-gc'];
  const wrappers = [
    [
      'local-node',
      [
        '@SETLOCAL',
        '@REM Forward %* to the local Node program',
        'REM Preserve the Node exit code',
        '@IF EXIST "%~dp0\\node.exe" (',
        `  @"%~dp0\\node.exe" ${flags.join(' ')} "%~dp0..\\my cli\\split tool" %*`,
        ')',
        '@ENDLOCAL',
        'EXIT /b %ERRORLEVEL%',
      ],
      splitScript,
      flags,
    ],
    [
      'dp0-node',
      ['@SET dp0=%~dp0', '"%dp0%\\node.exe" "%dp0%launcher" %* & EXIT /b %ERRORLEVEL%'],
      directScript,
    ],
    ['path-node', ['node.exe %~dp0launcher %*'], directScript],
    [
      'configured-node',
      ['SET _prog="%~dp0node.exe"', '"%_prog%" "%~dp0launcher" %*'],
      directScript,
    ],
  ];
  for (const [name, lines, script, nodeArgs] of wrappers) {
    const shim = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(shim, `${lines.join('\r\n')}\r\n`);
    cases.push([shim, script, nodeArgs]);
  }

  const args = ['--flag', 'a b'];
  for (const [shim, script, nodeArgs = []] of cases) {
    assert.deepEqual(
      buildSpawnCommand(shim, args, 'win32'),
      {
        cmd: process.execPath,
        args: [...nodeArgs, script, ...args],
        windowsVerbatimArguments: false,
      },
      path.basename(shim)
    );
  }
});

test('buildSpawnCommand leaves unsupported .cmd shims to cmd.exe', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-shim-fallback-'));
  t.after(() => rmTree(root));
  for (const [name, content] of [
    ['tool', '#!/usr/bin/env node\n'],
    ['flagged', '#!/usr/bin/env -S node --no-warnings\n'],
    ['shell', '#!/bin/sh\necho hi\n'],
    ['python', '#!/usr/bin/env python\n'],
    ['elf', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01])],
  ]) {
    fs.writeFileSync(path.join(root, name), content);
  }

  const launch = 'node "%~dp0\\tool" %*';
  const cases = {
    'bare-script': '"%~dp0\\tool" %*',
    'flagged-shebang': 'node "%~dp0\\flagged" %*',
    'shell-script': 'node "%~dp0\\shell" %*',
    'python-script': 'node "%~dp0\\python" %*',
    'elf-binary': 'node "%~dp0\\elf" %*',
    'missing-script': 'node "%~dp0\\missing" %*',
    'custom-env': `@SET CUSTOM_ENV=1\r\n${launch}`,
    'custom-dp0': `SET dp0=%CUSTOM_DIR%\r\n${launch}`,
    'custom-pathext': `SET PATHEXT=.JS&echo side effect\r\n${launch}`,
    'custom-program': 'SET "_prog=%~dp0\\sub\\node.exe"\r\n"%_prog%" "%~dp0\\tool" %*',
    'change-dir': `cd /d "%~dp0.."\r\n${launch}`,
    pushd: `pushd "%~dp0.."\r\n${launch}`,
    'env-option': 'node --flag=%CUSTOM_ENV% "%~dp0\\tool" %*',
    'env-script': 'node "%~dp0\\tool%CUSTOM_ENV%" %*',
    'bad-dp0': 'node "%~dp0%tool" %*',
    'lookalike-node': '"%~dp0\\not-node.exe" "%~dp0\\tool" %*',
    'script-arg': 'node "%~dp0\\tool" --fixed %*',
    pipe: `${launch} | more`,
    'chained-cd': `cd /d "%~dp0.." && ${launch}`,
    'chained-command': `${launch} & echo side effect`,
    'chained-boilerplate': `@SETLOCAL & echo side effect\r\n${launch}`,
    'chained-comment': `@REM Note & echo side effect\r\n${launch}`,
    'second-invocation': `${launch}\r\n${launch}`,
    'oversized-shim': `${launch}\r\nREM ${' '.repeat(8192)}\r\necho side effect`,
  };
  for (const [name, body] of Object.entries(cases)) {
    const shim = path.join(root, `${name}.cmd`);
    fs.writeFileSync(shim, `@ECHO off\r\n${body}\r\n`);
    const result = buildSpawnCommand(shim, ['--check'], 'win32');
    assert.equal(result.cmd, process.env.ComSpec || 'cmd.exe', name);
    assert.equal(result.windowsVerbatimArguments, true, name);
  }
});

test('win32 .cmd shims: ask and send --wait run an extensionless Node shim', WIN_ONLY, () => {
  const fx = createCmdShimFixture('cospan-win-noext-');
  try {
    const noExt = path.join(fx.binDir, 'scripts', 'fake-codex-noext');
    fs.writeFileSync(
      noExt,
      `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(FAKE_FILES.codex).href)});\n`
    );
    const shim = writeNpmCmdShim(fx.binDir, 'codex-noext', 'scripts\\fake-codex-noext');
    const env = { ...fx.env, CODEX_BIN: shim };
    const shellKey = Object.keys(env).find((key) => /^comspec$/i.test(key)) ?? 'ComSpec';
    env[shellKey] = path.join(fx.binDir, 'missing-cmd.exe');
    const opts = { cwd: fx.repo, env };

    const ask = runCospan(['ask', '--to', 'codex', '--prompt', 'noext ask'], opts);
    assert.equal(ask.code, 0, `ask failed: ${ask.stderr}\n${ask.stdout}`);
    assert.match(ask.stdout, /codex_model=/);
    assert.match(ask.stdout, /noext ask/);

    const send = runCospan(['send', '--to', 'codex', '--wait', '--prompt', 'noext send'], opts);
    assert.equal(send.code, 0, `send failed: ${send.stderr}\n${send.stdout}`);
    assert.match(send.stdout, /noext send/);
  } finally {
    rmTree(fx.root);
  }
});
