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
        assert.equal(parsed.targets[id].selection, 'path');
        assert.equal(parsed.targets[id].binary, fx.shims[id]);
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
          harnessReady: true,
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

test('buildSpawnCommand unwraps Node .cmd shims to their Node script', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-shim-node-'));
  t.after(() => rmTree(root));
  const binDir = path.join(root, 'bin');
  const pkgDir = path.join(root, 'my cli');
  fs.mkdirSync(binDir);
  fs.mkdirSync(pkgDir);

  const script = (name, shebang) => {
    const file = path.join(pkgDir, name);
    fs.writeFileSync(file, shebang ? `${shebang}\n` : 'process.exit(0);\n');
    return file;
  };
  const writeShim = (name, body) => {
    const shim = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(shim, `${body}\r\n`);
    return shim;
  };
  // Classic cmd-shim layout still emitted by Yarn 1.x and older npm.
  const twoBranchShim = (name, rel, { withSetlocal = false } = {}) =>
    writeShim(
      name,
      [
        '@ECHO off',
        'IF EXIST "%~dp0\\node.exe" (',
        `  "%~dp0\\node.exe" "%~dp0${rel}" %*`,
        ') ELSE (',
        ...(withSetlocal ? ['  @SETLOCAL', '  @SET PATHEXT=%PATHEXT:;.JS;=;%'] : []),
        `  node "%~dp0${rel}" %*`,
        ')',
      ].join('\r\n')
    );
  // Older cmd-shim v3.0.3 declares its `:find_dp0` helper after the launch.
  const trailingFindDp0Shim = (name, rel) =>
    writeShim(
      name,
      [
        '@ECHO off',
        'SETLOCAL',
        'CALL :find_dp0',
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ') ELSE (',
        '  SET "_prog=node"',
        '  SET PATHEXT=%PATHEXT:;.JS;=;%',
        ')',
        `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%${rel}" %*`,
        'GOTO :eof',
        '',
        ':find_dp0',
        'SET dp0=%~dp0',
        'EXIT /b',
      ].join('\r\n')
    );

  const args = ['--flag', 'a b'];
  const expectScript = (shim, target) =>
    assert.deepEqual(
      buildSpawnCommand(shim, args, 'win32'),
      { cmd: process.execPath, args: [target, ...args], windowsVerbatimArguments: false },
      path.basename(shim)
    );

  // Modern npm shims (%_prog%) for every script kind, including extensionless shebangs.
  for (const [name, shebang] of [
    ['tool.js', ''],
    ['tool.mjs', ''],
    ['tool.cjs', ''],
    ['env-node', '#!/usr/bin/env node'],
    ['env-node-split', '#!/usr/bin/env -S node'],
    ['usr-bin-node', '#!/usr/bin/node'],
  ]) {
    const target = script(name, shebang);
    expectScript(writeNpmCmdShim(binDir, `npm-${name}`, `..\\my cli\\${name}`), target);
  }

  // Classic two-branch shims unwrap for extension and shebang targets (incl. Yarn 1.x SETLOCAL).
  for (const [name, shebang, opts] of [
    ['legacy.js', '', {}],
    ['legacy-noext', '#!/usr/bin/env node', {}],
    ['yarn-legacy.js', '', { withSetlocal: true }],
  ]) {
    const target = script(name, shebang);
    expectScript(twoBranchShim(`two-branch-${name}`, `\\..\\my cli\\${name}`, opts), target);
  }

  // The trailing-`:find_dp0` cmd-shim v3 layout unwraps the same way.
  for (const [name, shebang] of [
    ['v3.js', ''],
    ['v3-noext', '#!/usr/bin/env node'],
  ]) {
    const target = script(name, shebang);
    expectScript(trailingFindDp0Shim(`v3-trailing-${name}`, `\\..\\my cli\\${name}`), target);
  }

  // Simple single-line Node shims.
  const simpleTarget = script('tool.js', '');
  for (const [name, body] of [
    ['simple-node', 'node "%~dp0\\..\\my cli\\tool.js" %*'],
    ['simple-node-exe', 'node.exe "%~dp0\\..\\my cli\\tool.js" %*'],
    ['simple-dp0-node', '"%~dp0\\node.exe" "%~dp0\\..\\my cli\\tool.js" %*'],
  ]) {
    expectScript(writeShim(name, `@ECHO off\r\n${body}`), simpleTarget);
  }
});

test('buildSpawnCommand leaves non-trivial .cmd shims to cmd.exe', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-shim-fallback-'));
  t.after(() => rmTree(root));
  const binDir = path.join(root, 'bin');
  const pkgDir = path.join(root, 'my cli');
  fs.mkdirSync(binDir);
  fs.mkdirSync(pkgDir);
  for (const [name, content] of [
    ['tool.js', 'process.exit(0);\n'],
    ['other.js', 'process.exit(0);\n'],
    ['flagged', '#!/usr/bin/env -S node --no-warnings\n'],
    ['shell', '#!/bin/sh\necho hi\n'],
    ['python', '#!/usr/bin/env python\n'],
    ['node-sh', '#!/usr/bin/node.sh\n'],
    ['env-py', '#!/opt/env.py node\n'],
    ['elf', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01])],
  ]) {
    fs.writeFileSync(path.join(pkgDir, name), content);
  }
  // Scripts the rejected `%~dp0` syntax would resolve to, so the shims fail on syntax alone.
  fs.writeFileSync(path.join(root, 'tool.js'), 'process.exit(0);\n');
  fs.writeFileSync(path.join(binDir, 'tool.js'), 'process.exit(0);\n');

  const dir = '%~dp0\\..\\my cli';
  const launch = `node "${dir}\\tool.js" %*`;
  const cases = {
    'non-node-launcher': `python "${dir}\\tool.js" %*`,
    'lookalike-node': `"%~dp0\\not-node.exe" "${dir}\\tool.js" %*`,
    'extra-node-flags': `node --max-old-space-size=4096 "${dir}\\tool.js" %*`,
    'extra-script-args': `node "${dir}\\tool.js" --fixed %*`,
    'bare-script': `"${dir}\\tool.js" %*`,
    'unquoted-script': 'node %~dp0\\..\\tool.js %*',
    'unquoted-spaced-script': `node ${dir}\\tool.js %*`,
    'flagged-shebang': `node "${dir}\\flagged" %*`,
    'shell-shebang': `node "${dir}\\shell" %*`,
    'python-shebang': `node "${dir}\\python" %*`,
    'node-sh-shebang': `node "${dir}\\node-sh" %*`,
    'env-py-shebang': `node "${dir}\\env-py" %*`,
    'elf-binary': `node "${dir}\\elf" %*`,
    'missing-script': `node "${dir}\\missing" %*`,
    'call-setup': `CALL setup\r\n${launch}`,
    'exit-before-launch': `EXIT /b 7\r\n${launch}`,
    'double-launch': `${launch}\r\n${launch}`,
    'unbalanced-prog-quote': `SET _prog=node"\r\n"%_prog%" "${dir}\\tool.js" %*`,
    'custom-env': `@SET CUSTOM_ENV=1\r\n${launch}`,
    'pnpm-node-path': `SETLOCAL\r\nSET "NODE_PATH=%~dp0\\node_modules"\r\n${launch}`,
    'custom-dp0': `SET dp0=%CUSTOM_DIR%\r\n${launch}`,
    'custom-pathext': `SET PATHEXT=.JS&echo side effect\r\n${launch}`,
    'custom-program': `SET "_prog=%~dp0\\sub\\node.exe"\r\n"%_prog%" "${dir}\\tool.js" %*`,
    'change-dir': `cd /d "%~dp0.."\r\n${launch}`,
    pushd: `pushd "%~dp0.."\r\n${launch}`,
    'env-option': `node --flag=%CUSTOM_ENV% "${dir}\\tool.js" %*`,
    'env-script': `node "${dir}\\tool%PATH%" %*`,
    'bad-dp0': 'node "%~dp0%tool.js" %*',
    'chained-command': `${launch} & echo side effect`,
    'chained-pipe': `${launch} | more`,
    'chained-comment': `@REM Note & echo side effect\r\n${launch}`,
    'mismatched-branches': [
      'IF EXIST "%~dp0\\node.exe" (',
      `  "%~dp0\\node.exe" "${dir}\\tool.js" %*`,
      ') ELSE (',
      `  node "${dir}\\other.js" %*`,
      ')',
    ].join('\r\n'),
    'oversized-shim': `${launch}\r\nREM ${' '.repeat(8192)}\r\necho side effect`,
  };
  for (const [name, body] of Object.entries(cases)) {
    const shim = path.join(binDir, `${name}.cmd`);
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
