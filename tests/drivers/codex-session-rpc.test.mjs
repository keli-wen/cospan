import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import {
  codexHomeIdentity,
  isFullyQualifiedCodexHome,
} from '../../src/runtime/targets/codex-home.mjs';
import {
  openCodexAppServer,
  terminateProcessTree,
} from '../../src/runtime/drivers/codex-app-server.mjs';
import {
  deleteCodexSession,
  classifyCodexDeletion,
  probeCodexSessionDeletion,
} from '../../src/runtime/drivers/codex-session-delete.mjs';
import { FAKE_FILES, rmTree } from '../helpers/windows.mjs';

const THREAD = '17be04dc-8bab-489b-9d14-0376ddfdae21';

test('forced teardown never directly signals an already-reaped child', (t) => {
  const groupKill = t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('no such process group'), { code: 'ESRCH' });
  });
  const child = { pid: 2_147_483_647, exitCode: 0, signalCode: null, kill: t.mock.fn() };
  terminateProcessTree(child);
  assert.equal(child.kill.mock.callCount(), 0);
  assert.equal(groupKill.mock.callCount(), process.platform === 'win32' ? 0 : 1);
  if (process.platform !== 'win32') {
    assert.deepEqual(groupKill.mock.calls[0].arguments, [-child.pid, 'SIGKILL']);
  }
});

test('Windows reported homes must include a drive or a complete UNC share', () => {
  for (const full of ['c:/home', '\\\\host\\share', '\\\\?\\C:\\home', '\\\\?\\UNC\\host\\share']) {
    assert.equal(isFullyQualifiedCodexHome(full, 'win32'), true, full);
  }
  for (const partial of ['\\foo\\bar', 'C:foo\\bar', '\\\\host', '\\\\?\\C:foo', '\\\\.\\pipe']) {
    assert.equal(isFullyQualifiedCodexHome(partial, 'win32'), false, partial);
  }
});

test('only an empty object or an exact known rejection resolves a sent deletion', () => {
  const classify = (response) => classifyCodexDeletion(response, THREAD).outcome;
  assert.equal(classify({ result: {} }), 'deleted');
  assert.equal(classify({ result: { deleted: false } }), 'uncertain');
  const rejection = (message, code = -32600) => classify({ error: { code, message } });
  assert.equal(
    rejection(`no rollout found for thread id ${THREAD.toUpperCase()}`),
    'already_deleted'
  );
  assert.equal(rejection(`no rollout found for thread id ${'0'.repeat(36)}`), 'uncertain');
  assert.equal(rejection(`could not delete ${THREAD}: unsupported operation`, -32603), 'uncertain');
});

function memoryChild(handler) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.unref = () => {};
  child.stdin = new Writable({
    write(chunk, _encoding, done) {
      const message = JSON.parse(chunk);
      queueMicrotask(() => handler(message, (frame) => child.stdout.write(`${frame}\r\n`)));
      done();
    },
    final(done) {
      queueMicrotask(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit('exit', 0);
        child.emit('close', 0);
      });
      done();
    },
  });
  return child;
}

function fixture(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-rpc-'));
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmTree(dir);
  });
  return { dir, home: codexHomeIdentity(dir) };
}

test('in-memory stdio verifies home, strict IDs, frame cap, and pre-send failure', async (t) => {
  const { home } = fixture(t);
  const methods = [];
  const spawnChild = (_cmd, _args, options) => {
    assert.equal(options.cwd, os.tmpdir());
    assert.equal(options.env.CODEX_HOME, home.path);
    assert.equal(options.env.CODEX_SQLITE_HOME, home.path);
    assert.equal(options.windowsHide, true);
    assert.equal(options.detached, process.platform !== 'win32');
    return memoryChild(({ id, method, params }, reply) => {
      methods.push(method);
      if (method === 'initialize') {
        assert.equal(params.capabilities.experimentalApi, true);
        reply(JSON.stringify({ id, result: { codexHome: home.path } }));
      } else if (method === 'thread/delete') {
        if (methods.length === 3) {
          reply(JSON.stringify({ id: String(id), result: {} }));
          const error = { code: -32600, message: `thread not found: ${THREAD.toUpperCase()}` };
          reply(JSON.stringify({ id, error }));
        } else {
          reply('x'.repeat(1024 * 1024 + 1));
        }
      }
    });
  };
  const client = await openCodexAppServer(FAKE_FILES.codex, home, { spawnChild });
  try {
    assert.equal((await deleteCodexSession(client, THREAD)).outcome, 'already_deleted');
    assert.equal((await deleteCodexSession(client, THREAD)).outcome, 'uncertain');
    assert.equal((await deleteCodexSession(client, THREAD)).outcome, 'failed');
    assert.deepEqual(methods, ['initialize', 'initialized', 'thread/delete', 'thread/delete']);
  } finally {
    await client.close();
  }
});

test('in-memory handshake refuses unsafe storage even if the reported home matches', async (t) => {
  const { dir, home } = fixture(t);
  const methods = [];
  const spawnChild = () =>
    memoryChild(({ id, method }, reply) => {
      methods.push(method);
      fs.writeFileSync(path.join(dir, 'config.toml'), "sqlite_home = '..'");
      reply(JSON.stringify({ id, result: { codexHome: home.path } }));
    });
  await assert.rejects(openCodexAppServer(FAKE_FILES.codex, home, { spawnChild }), /sqlite_home/);
  assert.deepEqual(methods, ['initialize']);
  await assert.rejects(openCodexAppServer(FAKE_FILES.codex, home, { spawnChild }), /sqlite_home/);
  assert.deepEqual(methods, ['initialize'], 'also verify storage before spawning');
});

test('offline capability probe requires both advertised deletion flags', (t) => {
  fixture(t, { FAKE_CODEX_NO_RETENTION: '0' });
  assert.deepEqual(probeCodexSessionDeletion(FAKE_FILES.codex), { ok: true });
  process.env.FAKE_CODEX_NO_RETENTION = '1';
  assert.match(probeCodexSessionDeletion(FAKE_FILES.codex).error, /did not verify --stdio/);
  assert.equal(probeCodexSessionDeletion(null).ok, false);
});

for (const [mode, expected] of [
  ['deleted', 'deleted'],
  ['already_deleted', 'already_deleted'],
  ['not_found', 'already_deleted'],
  ['wrong_uuid', 'uncertain'],
  ['in_use', 'in_use'],
  ['blocked_by_reference', 'blocked_by_reference'],
  ['unsupported', 'unsupported'],
  ['failed', 'uncertain'],
  ['timeout', 'uncertain'],
  ['crash', 'uncertain'],
  ['malformed', 'uncertain'],
  ['wrong_id', 'uncertain'],
  ['invalid_result', 'uncertain'],
  ['nonempty_result', 'uncertain'],
]) {
  test(`Codex stdio delete: ${mode} becomes ${expected}`, async (t) => {
    const { dir, home } = fixture(t, { FAKE_CODEX_DELETE_OUTCOME: mode });
    const client = await openCodexAppServer(FAKE_FILES.codex, home);
    try {
      const result = await deleteCodexSession(client, THREAD, { budget: 400 });
      assert.equal(result.outcome, expected);
      assert.equal(fs.readFileSync(path.join(dir, 'deletes.log'), 'utf8').trim(), THREAD);
      assert.equal(
        fs.readFileSync(path.join(dir, 'initialized.log'), 'utf8').trim(),
        'initialized'
      );
    } finally {
      await client.close();
    }
  });
}

test('a mismatched or missing home aborts before initialized and deletion', async (t) => {
  const { dir, home } = fixture(t, { FAKE_CODEX_REPORTED_HOME: '' });
  for (const reported of ['', os.tmpdir()]) {
    process.env.FAKE_CODEX_REPORTED_HOME = reported;
    await assert.rejects(openCodexAppServer(FAKE_FILES.codex, home), /did not confirm/);
    assert.equal(fs.existsSync(path.join(dir, 'initialized.log')), false);
    assert.equal(fs.existsSync(path.join(dir, 'deletes.log')), false);
  }
});

test('close escalates and awaits teardown when exit precedes pipe closure', async (t) => {
  const { home } = fixture(t);
  let terminated = false;
  const child = memoryChild(({ id }, reply) => {
    if (id) reply(JSON.stringify({ id, result: { codexHome: home.path } }));
  });
  child.stdin._final = (done) => {
    child.emit('exit', 0);
    done();
  };
  const client = await openCodexAppServer(FAKE_FILES.codex, home, {
    spawnChild: () => child,
    async terminate(received) {
      assert.equal(received, child);
      child.emit('close', 0);
      await new Promise((resolve) => setTimeout(resolve, 30));
      terminated = true;
    },
  });
  await client.close();
  assert.equal(terminated, true);
});

test('spawn errors close promptly even without a close event or PID', async (t) => {
  const { home } = fixture(t);
  const child = memoryChild(() => {});
  child.stdin._final = (done) => done();
  let terminated = false;
  const start = Date.now();
  await assert.rejects(
    openCodexAppServer(FAKE_FILES.codex, home, {
      spawnChild() {
        queueMicrotask(() => child.emit('error', new Error('spawn failed')));
        return child;
      },
      terminate() {
        terminated = true;
      },
    }),
    /could not launch Codex app-server/
  );
  assert.equal(terminated, false);
  assert.ok(Date.now() - start < 1000);
});

test('handshake errors survive a failure to close app-server pipes', async (t) => {
  const { home } = fixture(t);
  const child = memoryChild(({ id }, reply) => reply(JSON.stringify({ id, result: {} })));
  child.stdin._final = (done) => done();
  await assert.rejects(
    openCodexAppServer(FAKE_FILES.codex, home, {
      spawnChild: () => child,
      terminate() {},
    }),
    /did not confirm the recorded CODEX_HOME/
  );
});

async function waitForExit(pid) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`process ${pid} survived app-server shutdown`);
}

test('close terminates the wrapper and its app-server grandchild', async (t) => {
  const { dir, home } = fixture(t, { FAKE_CODEX_SHUTDOWN_HANG: '1' });
  const wrapper = path.join(dir, 'wrapper.mjs');
  const wrapperPid = path.join(dir, 'wrapper.pid');
  fs.writeFileSync(
    wrapper,
    `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
fs.writeFileSync(${JSON.stringify(wrapperPid)}, String(process.pid));
const args = [${JSON.stringify(FAKE_FILES.codex)}, ...process.argv.slice(2)];
const child = spawn(process.execPath, args,
  { stdio: 'inherit', windowsHide: true });
child.once('exit', (code) => process.exit(code ?? 1));
`
  );
  const client = await openCodexAppServer(wrapper, home);
  const pids = ['wrapper.pid', 'app-server.pid'].map((file) =>
    Number(fs.readFileSync(path.join(dir, file), 'utf8'))
  );
  try {
    const start = Date.now();
    await client.close();
    assert.ok(Date.now() - start < 8000);
    for (const pid of pids) await waitForExit(pid);
  } finally {
    for (const pid of pids.reverse()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  }
});
