import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSpawnCommand } from '../targets/registry.mjs';
import { pinCodexHomeEnv } from '../targets/codex-home.mjs';

function helpSupports(binary, subcommand, flag, cwd, timeout) {
  const command = buildSpawnCommand(binary, [subcommand, '--help']);
  const result = spawnSync(command.cmd, command.args, {
    cwd,
    env: pinCodexHomeEnv(process.env, { path: cwd }),
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 256 * 1024,
    windowsHide: true,
    windowsVerbatimArguments: Boolean(command.windowsVerbatimArguments),
  });
  const text = `${result.stdout}\n${result.stderr}`;
  return !result.error && result.status === 0 && text.split(/[\s,=]+/u).includes(flag);
}

export function probeCodexSessionDeletion(binary, { timeout = 5000 } = {}) {
  if (!binary) return { ok: false, error: 'Codex CLI not found' };
  let directory;
  try {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-codex-probe-'));
    for (const [subcommand, flag] of [
      ['app-server', '--stdio'],
      ['delete', '--force'],
    ]) {
      if (!helpSupports(binary, subcommand, flag, directory, timeout)) {
        return { ok: false, error: `Codex ${subcommand} --help did not verify ${flag}` };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'could not run offline Codex retention capability probe' };
  } finally {
    if (directory) {
      try {
        fs.rmSync(directory, { recursive: true, force: true });
      } catch {}
    }
  }
}

export function classifyCodexDeletion(response, threadId) {
  const unexpected = { outcome: 'uncertain', error: 'unexpected Codex thread/delete response' };
  if (!response) return unexpected;
  if (Object.hasOwn(response, 'result')) {
    const { result } = response;
    return result &&
      Object.getPrototypeOf(result) === Object.prototype &&
      Object.keys(result).length === 0 &&
      !Object.hasOwn(response, 'error')
      ? { outcome: 'deleted' }
      : unexpected;
  }
  const { code, message } = response.error ?? {};
  if (!Number.isInteger(code) || typeof message !== 'string') return unexpected;
  return classifyRejection(code, message.trim().toLowerCase(), threadId);
}

function classifyRejection(code, text, threadId) {
  const missing = /^(?:no rollout found for thread id |thread not found: )([0-9a-f-]+)$/u;
  if (
    code === -32601 ||
    (code === -32600 && /^(?:unsupported operation|thread\/delete is not supported)$/u.test(text))
  ) {
    return { outcome: 'unsupported', error: `Codex rejected thread/delete (RPC ${code})` };
  }
  if (code === -32600 && missing.exec(text)?.[1] === threadId.toLowerCase()) {
    return { outcome: 'already_deleted' };
  }
  if (code === -32600 && /^thread \S+ already has an active writer$/u.test(text)) {
    return { outcome: 'in_use' };
  }
  if (
    code === -32600 &&
    (/^cannot delete thread while attached thread\b/u.test(text) ||
      /^cannot delete thread \S+: forked history still references it$/u.test(text) ||
      /^cannot delete thread\b.*\bexternal references?\b/u.test(text))
  ) {
    return { outcome: 'blocked_by_reference' };
  }
  // An unexpected rejection can occur after Codex changes the filesystem.
  return { outcome: 'uncertain', error: `Codex rejected thread/delete (RPC ${code})` };
}

export async function deleteCodexSession(rpc, threadId, options) {
  let response;
  try {
    response = await rpc.request('thread/delete', { threadId }, options);
  } catch (error) {
    return { outcome: error.mayHaveSent ? 'uncertain' : 'failed', error: error.message };
  }
  return classifyCodexDeletion(response, threadId);
}
