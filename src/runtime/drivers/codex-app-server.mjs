import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { buildSpawnCommand } from '../targets/registry.mjs';
import { PACKAGE_VERSION } from '../targets/package-bin.mjs';
import {
  codexHomeIdentity,
  isFullyQualifiedCodexHome,
  pinCodexHomeEnv,
  sameCodexHome,
  verifyCodexStorage,
} from '../targets/codex-home.mjs';

export const RPC_TIMEOUT_MS = 15_000;
export const RPC_SHUTDOWN_MS = 8000;
const MAX_FRAME_BYTES = 1024 * 1024;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function boundedWait(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function terminateProcessTree(child) {
  const running = child.exitCode == null && child.signalCode == null;
  if (running && process.platform === 'win32' && child.pid) {
    const system = process.env.SystemRoot;
    const taskkill = system ? path.join(system, 'System32', 'taskkill.exe') : 'taskkill.exe';
    const command = buildSpawnCommand(taskkill, ['/PID', String(child.pid), '/T', '/F']);
    const result = spawnSync(command.cmd, command.args, {
      timeout: 1500,
      killSignal: 'SIGKILL',
      stdio: 'ignore',
      windowsHide: true,
    });
    if (result.status === 0) return;
  }
  if (process.platform !== 'win32' && child.pid > 1) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {}
  }
  if (running) child.kill('SIGKILL');
}

function frameReader(onFrame, fail) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  return (chunk) => {
    const lines = decoder.write(chunk).split('\n');
    lines[0] = pending + lines[0];
    pending = lines.pop();
    for (const line of lines) {
      if (Buffer.byteLength(line) > MAX_FRAME_BYTES) return fail('oversized app-server frame');
      if (!line.trim()) continue;
      try {
        onFrame(JSON.parse(line));
      } catch {
        return fail('malformed app-server frame');
      }
    }
    if (Buffer.byteLength(pending) > MAX_FRAME_BYTES) fail('oversized app-server frame');
  };
}

function validResponse(frame) {
  if (frame.jsonrpc !== undefined && frame.jsonrpc !== '2.0') return false;
  if (Object.hasOwn(frame, 'result')) {
    return isObject(frame.result) && !Object.hasOwn(frame, 'error');
  }
  return (
    isObject(frame.error) &&
    Number.isInteger(frame.error.code) &&
    typeof frame.error.message === 'string'
  );
}

function makeRpcClient(child, { timeoutMs, terminate }) {
  let pending;
  let failed;
  let nextId = 0;
  const fail = (reason) => {
    failed ||= reason;
    pending?.settle(new Error(failed));
  };
  const onFrame = (frame) => {
    if (!isObject(frame)) return fail('invalid app-server envelope');
    if (typeof frame.method === 'string') return;
    if (!Object.hasOwn(frame, 'id')) return fail('missing app-server response ID');
    if (!pending || frame.id !== pending.id) return;
    if (!validResponse(frame)) return fail('invalid app-server response');
    pending.settle(null, frame);
  };
  const closed = new Promise((resolve) => {
    child.once('close', () => resolve(true));
    child.once('error', () => {
      if (!child.pid) resolve(true);
    });
  });
  child.on('error', () => fail('could not launch Codex app-server'));
  child.stdout.on('end', () => fail('Codex app-server stdout closed'));
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', () => fail('Codex app-server pipe error'));
  }
  child.stdout.on('data', frameReader(onFrame, fail));
  // Drain stderr without retaining native messages, which may include private data.
  child.stderr.resume();

  function write(frame) {
    if (failed || !child.stdin.writable) throw new Error(failed || 'app-server stdin closed');
    child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  function request(method, params, { budget = timeoutMs } = {}) {
    if (pending) throw new Error('a Codex app-server request is already in flight');
    if (failed || !child.stdin.writable) {
      throw new Error(failed || 'app-server stdin closed');
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(`Codex ${method} timed out`), budget);
      pending = {
        id: ++nextId,
        settle(error, frame) {
          clearTimeout(timer);
          pending = null;
          if (error) reject(Object.assign(error, { mayHaveSent: true }));
          else resolve(frame);
        },
      };
      try {
        write({ id: pending.id, method, params });
      } catch (error) {
        pending.settle(error);
      }
    });
  }

  async function close() {
    try {
      child.stdin.end();
      if (!(await boundedWait(closed, 3000))) {
        try {
          await terminate(child);
        } catch {}
      }
      if (!(await boundedWait(closed, 2000))) {
        throw new Error('Codex app-server did not exit and close its pipes');
      }
    } finally {
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
      child.unref();
    }
  }

  return { request, write, close };
}

export async function openCodexAppServer(
  binary,
  home,
  { timeoutMs = RPC_TIMEOUT_MS, terminate = terminateProcessTree, spawnChild = spawn } = {}
) {
  const verified = verifyCodexStorage(home);
  const cwd = os.tmpdir();
  const command = buildSpawnCommand(binary, ['app-server', '--stdio']);
  const child = spawnChild(command.cmd, command.args, {
    cwd,
    env: pinCodexHomeEnv(process.env, verified),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
    windowsVerbatimArguments: Boolean(command.windowsVerbatimArguments),
  });
  const rpc = makeRpcClient(child, { timeoutMs, terminate });
  try {
    const init = await rpc.request('initialize', {
      clientInfo: { name: 'cospan', version: PACKAGE_VERSION },
      capabilities: { experimentalApi: true },
    });
    const returned = init.result?.codexHome;
    if (typeof returned !== 'string' || !matchesReportedHome(returned, verified)) {
      throw new Error('Codex app-server did not confirm the recorded CODEX_HOME');
    }
    verifyCodexStorage(verified);
    rpc.write({ method: 'initialized' });
    return rpc;
  } catch (error) {
    try {
      await rpc.close();
    } catch {}
    throw error;
  }
}

function matchesReportedHome(reported, expected) {
  try {
    return (
      isFullyQualifiedCodexHome(reported) && sameCodexHome(codexHomeIdentity(reported), expected)
    );
  } catch {
    return false;
  }
}
