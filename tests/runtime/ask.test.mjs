import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { COSPAN_BIN as BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

const { agy: FAKE_AGY, codex: FAKE_CODEX } = FAKE_FILES;

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-ask-test-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# temp repo\n');
  spawnSync('git', ['add', 'README.md'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function killSafe(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
}

function readPidFile(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

async function waitUntilDead(pid, maxMs = 2000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline && pidAlive(pid)) {
    await new Promise((r) => setTimeout(r, 50));
  }
  return !pidAlive(pid);
}

function runCospan(args, { cwd, env = {}, input, timeout = 30_000 } = {}) {
  const cfgDir = `${cwd}-cospan-cfg`;
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    input,
    timeout,
    encoding: 'utf8',
    env: {
      ...process.env,
      AGY_BIN: FAKE_AGY,
      CODEX_BIN: FAKE_CODEX,
      COSPAN_CONFIG_DIR: cfgDir,
      ...env,
    },
  });
  return {
    code: r.status ?? -1,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    error: r.error || null,
  };
}

async function withAskRepo(fn) {
  const repo = makeTempGitRepo();
  const cfgDir = `${repo}-cospan-cfg`;
  const baseEnv = { COSPAN_HOME: cfgDir, COSPAN_NO_UPDATE_CHECK: '1' };
  const pidFiles = [];
  const pidFile = (name) => {
    const file = path.join(cfgDir, name);
    pidFiles.push(file);
    return file;
  };
  fs.mkdirSync(cfgDir, { recursive: true });
  try {
    await fn({ repo, cfgDir, baseEnv, pidFile });
  } finally {
    for (const file of pidFiles) killSafe(readPidFile(file));
    rmTree(repo);
    rmTree(cfgDir);
  }
}

test('ask foreground works for agy and codex (unrestricted default + --restricted)', () =>
  withAskRepo(({ repo, baseEnv }) => {
    const agyRes = runCospan(['ask', '--to', 'agy', '--prompt', 'hello agy'], {
      cwd: repo,
      env: baseEnv,
    });
    assert.equal(agyRes.code, 0, agyRes.stderr);
    assert.match(
      agyRes.stdout,
      /AGY_ASK_OK model=gemini-4-hydrogen-medium mode=plan skip_perms=true sandbox=false/
    );

    const codexRes = runCospan(['ask', '--to', 'codex', '--prompt', 'hello codex'], {
      cwd: repo,
      env: baseEnv,
    });
    assert.equal(codexRes.code, 0, codexRes.stderr);
    assert.match(codexRes.stdout, /codex_model=gpt-6\.2-sol/);
    assert.match(codexRes.stdout, /bypass=true/);

    const restrictedCodex = runCospan(
      ['ask', '--to', 'codex', '--restricted', '--prompt', 'hello restricted'],
      { cwd: repo, env: baseEnv }
    );
    assert.equal(restrictedCodex.code, 0, restrictedCodex.stderr);
    assert.match(restrictedCodex.stdout, /bypass=false sandbox=read-only/);
  }));

test('ask bounds post-exit pipe drain with lingering descendant and preserves UTF-8', () =>
  withAskRepo(({ repo, baseEnv, pidFile }) => {
    const holderPidFile = pidFile('holder.pid');
    const cjkPrompt = '中文边界测试 — 确认 UTF-8 多字节完整性';
    const res = runCospan(['ask', '--to', 'codex', '--prompt', cjkPrompt], {
      cwd: repo,
      timeout: 10_000,
      env: {
        ...baseEnv,
        FAKE_CODEX_LINGER_PIPE_MS: '6000',
        FAKE_CODEX_HOLDER_PID_FILE: holderPidFile,
      },
    });
    const holderPid = readPidFile(holderPidFile);
    assert.equal(res.error, null, `spawn error: ${res.error?.message}`);
    assert.equal(res.code, 0, `stderr=${res.stderr}\nstdout=${res.stdout}`);
    assert.match(res.stdout, /codex_model=gpt-6\.2-sol/);
    assert.ok(res.stdout.includes(cjkPrompt), `expected CJK text in stdout:\n${res.stdout}`);
    assert.ok(!res.stdout.includes('\uFFFD'), `unexpected UTF-8 replacement char:\n${res.stdout}`);
    assert.equal(pidAlive(holderPid), true, `expected holder ${holderPid} alive when ask returned`);
  }));

test('ask handles launch failure, combined maxBuffer, truncated stdin, long timeout', () =>
  withAskRepo(async ({ repo, baseEnv, pidFile }) => {
    const workerPidFile = pidFile('overflow-worker.pid');
    const stdinHolderPidFile = pidFile('stdin-holder.pid');

    const missingRes = runCospan(['ask', '--to', 'codex', '--prompt', 'hello'], {
      cwd: repo,
      env: { ...baseEnv, CODEX_BIN: path.join(repo, 'missing-codex-binary') },
    });
    assert.equal(missingRes.code, 1, missingRes.stderr);
    assert.match(missingRes.stderr, /failed to launch codex:/);

    const overflowRes = runCospan(['ask', '--to', 'codex', '--prompt', 'hello'], {
      cwd: repo,
      env: {
        ...baseEnv,
        FAKE_CODEX_OVERFLOW_BYTES: String(17 * 1024 * 1024),
        FAKE_CODEX_OVERFLOW_STDERR_BYTES: String(17 * 1024 * 1024),
        FAKE_CODEX_SPAWN_WORKER_PID_FILE: workerPidFile,
      },
    });
    assert.equal(overflowRes.code, 1, overflowRes.stderr);
    assert.match(overflowRes.stderr, /ask output exceeded maxBuffer/);
    const workerPid = readPidFile(workerPidFile);
    assert.ok(workerPid, 'expected overflow worker PID file');
    assert.equal(await waitUntilDead(workerPid), true, `worker ${workerPid} survived maxBuffer`);

    const largePrompt = 'p'.repeat(400 * 1024);
    const epipeRes = runCospan(['ask', '--to', 'codex', '--stdin'], {
      cwd: repo,
      input: largePrompt,
      env: { ...baseEnv, FAKE_CODEX_CLOSE_STDIN_EARLY: '1' },
    });
    assert.equal(epipeRes.code, 1, epipeRes.stderr);
    assert.match(epipeRes.stderr, /failed to write prompt to codex:/);

    const heldStdinRes = runCospan(['ask', '--to', 'codex', '--stdin'], {
      cwd: repo,
      timeout: 10_000,
      input: largePrompt,
      env: {
        ...baseEnv,
        FAKE_CODEX_HOLD_STDIN_MS: '6000',
        FAKE_CODEX_STDIN_HOLDER_PID_FILE: stdinHolderPidFile,
      },
    });
    assert.equal(heldStdinRes.error, null, `spawn error: ${heldStdinRes.error?.message}`);
    assert.equal(heldStdinRes.code, 1, heldStdinRes.stderr);
    assert.match(
      heldStdinRes.stderr,
      /failed to write prompt to codex: stdin did not finish writing before exit/
    );

    const longTimeoutRes = runCospan(
      ['ask', '--to', 'codex', '--timeout', '600h', '--prompt', 'long timeout ok'],
      { cwd: repo, env: baseEnv }
    );
    assert.equal(longTimeoutRes.code, 0, longTimeoutRes.stderr);
    assert.match(longTimeoutRes.stdout, /long timeout ok/);
    assert.doesNotMatch(longTimeoutRes.stderr, /timed out|TimeoutOverflowWarning/);
  }));

test(
  'ask forwards SIGTERM to child process tree and exits promptly on POSIX',
  { skip: process.platform === 'win32', timeout: 15000 },
  () =>
    withAskRepo(async ({ repo, cfgDir, baseEnv, pidFile }) => {
      const workerPidFile = pidFile('sigterm-worker.pid');
      const child = spawn(
        process.execPath,
        [BIN, 'ask', '--to', 'codex', '--timeout', '30s', '--prompt', 'Hang for SIGTERM'],
        {
          cwd: repo,
          env: {
            ...process.env,
            ...baseEnv,
            CODEX_BIN: FAKE_CODEX,
            COSPAN_CONFIG_DIR: cfgDir,
            FAKE_CODEX_HANG: '1',
            FAKE_CODEX_SPAWN_WORKER_PID_FILE: workerPidFile,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      let stderr = '';
      child.stderr.on('data', (c) => {
        stderr += c.toString('utf8');
      });

      const deadline = Date.now() + 5000;
      let workerPid = null;
      while (Date.now() < deadline && !(workerPid = readPidFile(workerPidFile))) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(pidAlive(workerPid), true, `worker never started; stderr=${stderr}`);

      child.kill('SIGTERM');
      const exitCode = await new Promise((resolve) => child.once('close', (code) => resolve(code)));
      assert.equal(exitCode, 143, `expected exit 143, got ${exitCode}\nstderr=${stderr}`);
      assert.match(stderr, /ask interrupted by SIGTERM/);
      assert.equal(await waitUntilDead(workerPid), true, `worker ${workerPid} survived SIGTERM`);
    })
);

test(
  'ask reports the signal that killed a child after valid output',
  {
    skip: process.platform === 'win32',
  },
  () =>
    withAskRepo(({ repo, baseEnv }) => {
      const file = path.join(repo, 'signaled.mjs');
      fs.writeFileSync(
        file,
        [
          'process.stdin.resume();',
          "process.stdin.on('end', () => {",
          "  process.stdout.write(JSON.stringify({ response: 'done' }), () => {",
          "    process.kill(process.pid, 'SIGKILL');",
          '  });',
          '});',
        ].join('\n')
      );
      const res = runCospan(['ask', '--to', 'agy', '--prompt', 'ping'], {
        cwd: repo,
        env: { ...baseEnv, AGY_BIN: file },
      });
      assert.equal(res.code, 1, res.stderr);
      assert.equal(res.stdout, '');
      assert.match(res.stderr, /terminated by signal SIGKILL/);
    })
);

test('CLI failures retain the original message and diagnose only relevant errors', () =>
  withAskRepo(({ repo, cfgDir, baseEnv }) => {
    const binary = path.join(cfgDir, 'fake-cli.mjs');
    fs.writeFileSync(binary, 'console.error(process.env.TEST_ERROR); process.exit(1);');
    for (const [message, expected] of [
      ['error: unexpected argument --json found', 'latest version'],
      ['Unauthorized: authentication failed', 'subscription'],
      ['The model is not supported with this account', 'subscription'],
      ['Network connection reset', null],
    ]) {
      const result = runCospan(['ask', '--to', 'codex', '--prompt', 'hello'], {
        cwd: repo,
        env: { ...baseEnv, CODEX_BIN: binary, TEST_ERROR: message },
      });
      assert.equal(result.code, 1, result.stderr);
      assert.ok(result.stderr.includes(message), result.stderr);
      if (expected) {
        assert.ok(result.stderr.includes(binary), result.stderr);
        assert.ok(result.stderr.includes(expected), result.stderr);
        assert.match(result.stderr, /cospan doctor --check/);
      } else assert.doesNotMatch(result.stderr, /doctor --check/);
    }
  }));
