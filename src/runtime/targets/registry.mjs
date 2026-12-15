import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readTextRetry, replaceFile } from '../file-io.mjs';
import { targetsFilePath } from './config.mjs';

export function loadTargets() {
  try {
    const { targets } = JSON.parse(readTextRetry(targetsFilePath()));
    return targets && typeof targets === 'object' && !Array.isArray(targets) ? targets : null;
  } catch (error) {
    // Never overwrite an unreadable file that may contain explicit pins.
    return error.code === 'ENOENT' ? {} : null;
  }
}

export function saveTargets(targets) {
  const file = targetsFilePath();
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const payload = { updated_at: new Date().toISOString(), targets };
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n');
    replaceFile(tmp, file);
    return file;
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    return null;
  }
}

const CANDIDATE_SPECS = {
  agy: {
    envVar: 'AGY_BIN',
    binName: 'agy',
    phase: 1,
    winProgramSubpath: ['Antigravity', 'bin', 'agy'],
    posixFallbacks: (home) => [
      path.join(home, '.local', 'bin', 'agy'),
      '/opt/homebrew/bin/agy',
      '/usr/local/bin/agy',
    ],
  },
  codex: {
    envVar: 'CODEX_BIN',
    binName: 'codex',
    phase: 1,
    winProgramSubpath: ['Codex', 'bin', 'codex'],
    posixFallbacks: (home) => [
      '/opt/homebrew/bin/codex',
      path.join(home, '.local', 'bin', 'codex'),
      '/usr/local/bin/codex',
      '/Applications/Codex.app/Contents/Resources/codex',
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    ],
  },
  claude: {
    envVar: 'CLAUDE_BIN',
    binName: 'claude',
    phase: 1,
    winProgramSubpath: ['claude', 'bin', 'claude'],
    posixFallbacks: (home) => [
      '/opt/homebrew/bin/claude',
      path.join(home, '.local', 'bin', 'claude'),
      '/usr/local/bin/claude',
    ],
  },
  dsh: {
    envVar: 'DSH_BIN',
    binName: 'dsh',
    phase: 1,
    winProgramSubpath: ['DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh'],
    posixFallbacks: (home) => [
      path.join(home, '.local', 'bin', 'dsh'),
      '/opt/homebrew/bin/dsh',
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
    ],
  },
  grok: {
    envVar: 'GROK_BIN',
    binName: 'grok',
    phase: 1,
    winProgramSubpath: ['Grok', 'bin', 'grok'],
    winFallbacks: (home) => [path.join(home, '.grok', 'bin', 'grok')],
    posixFallbacks: (home) => [
      path.join(home, '.grok', 'bin', 'grok'),
      path.join(home, '.local', 'bin', 'grok'),
      '/opt/homebrew/bin/grok',
      '/usr/local/bin/grok',
    ],
  },
  pi: {
    envVar: 'PI_BIN',
    binName: 'pi',
    phase: 1,
    winProgramSubpath: ['pi', 'bin', 'pi'],
    posixFallbacks: (home) => [
      path.join(home, '.local', 'bin', 'pi'),
      '/opt/homebrew/bin/pi',
      '/usr/local/bin/pi',
    ],
  },
};

function isExecutableFile(filePath, { allowNodeScript = true, platform = process.platform } = {}) {
  if (typeof filePath !== 'string' || !filePath) return false;
  try {
    if (!fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) return false;
    if (allowNodeScript && /\.(mjs|cjs|js)$/i.test(filePath)) return true;
    if (platform !== 'win32') fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveWithExts(stem, platform = process.platform) {
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const ext of exts) {
    const full = stem + ext;
    if (isExecutableFile(full, { platform })) return full;
  }
  return null;
}

function envValue(env, key, platform) {
  if (platform !== 'win32' || env === process.env || env[key] !== undefined) return env[key];
  // Windows process.env ignores case, but plain copies of it do not.
  const name = Object.keys(env).find((k) => k.toUpperCase() === key);
  return name && env[name];
}

function whichBinary(binName, env = process.env, platform = process.platform) {
  const pathEnv = envValue(env, 'PATH', platform) ?? '';
  const windows = platform === 'win32';
  for (const rawDir of pathEnv.split(windows ? ';' : ':')) {
    const dir = (windows ? rawDir.trim() : rawDir).replace(/^"|"$/g, '');
    if (!dir) continue;
    const found = resolveWithExts(path.resolve(dir, binName), platform);
    if (found) return found;
  }
  return null;
}

function fallbackCandidates(spec, platform, env) {
  const home =
    envValue(env, platform === 'win32' ? 'USERPROFILE' : 'HOME', platform) || os.homedir();
  if (platform !== 'win32') return spec.posixFallbacks(home);
  const appData = envValue(env, 'APPDATA', platform) || path.join(home, 'AppData', 'Roaming');
  const localAppData =
    envValue(env, 'LOCALAPPDATA', platform) || path.join(home, 'AppData', 'Local');
  return [
    ...(spec.winFallbacks ? spec.winFallbacks(home) : []),
    path.join(appData, 'npm', spec.binName),
    path.join(home, '.local', 'bin', spec.binName),
    path.join(localAppData, 'Programs', ...spec.winProgramSubpath),
  ];
}

export function resolveTarget(id, { env = process.env, platform = process.platform } = {}) {
  const missing = { binary: null, selection: null };
  if (!Object.hasOwn(CANDIDATE_SPECS, id)) return missing;
  const spec = CANDIDATE_SPECS[id];
  const override = envValue(env, spec.envVar, platform);
  if (override) return { binary: override, selection: 'env' };

  const saved = loadTargets()?.[id];
  if (saved?.pinned === true && isExecutableFile(saved.binary, { platform })) {
    return { binary: saved.binary, selection: 'pinned' };
  }
  const fromPath = whichBinary(spec.binName, env, platform);
  if (fromPath) return { binary: fromPath, selection: 'path' };

  for (const stem of fallbackCandidates(spec, platform, env)) {
    const binary = resolveWithExts(stem, platform);
    if (binary) return { binary, selection: 'fallback' };
  }
  // GUI hosts may not inherit a shell's version-manager PATH.
  if (saved?.pinned !== true && isExecutableFile(saved?.binary, { platform })) {
    return { binary: saved.binary, selection: 'remembered' };
  }
  return missing;
}

export function resolveTargetBinary(id) {
  return resolveTarget(id).binary;
}

const SHIM_DP0 = String.raw`(?:%~dp0|%dp0%)[\\/]*`;
const SHIM_NODE = String.raw`@?(?:node(?:\.exe)?|"${SHIM_DP0}node\.exe")`;
const SHIM_SCRIPT = String.raw`"${SHIM_DP0}([^"%*\n!&|<>^:]+)"`;
const SHIM_PATHEXT = String.raw`@?set "?pathext=%pathext:;\.js;=;%"?`;
const SHIM_FIND_DP0 = [':find_dp0', String.raw`set[ \t]+"?dp0=%~dp0"?`, 'exit /b'];
const SHIM_PROG_EXEC = [
  String.raw`endlocal[ \t]*&[ \t]*goto[ \t]+#_undefined_#[ \t]+2>[ \t]*nul`,
  String.raw`\|\|[ \t]*title[ \t]+%comspec%[ \t]*&[ \t]*"%_prog%"[ \t]+${SHIM_SCRIPT}[ \t]+%\*`,
].join(String.raw`[ \t]*`);
const SHIM_PROG_SETUP = [
  '@?setlocal',
  'call :find_dp0',
  String.raw`@?if exist "${SHIM_DP0}node\.exe" \(`,
  String.raw`set "_prog=${SHIM_DP0}node\.exe"`,
  String.raw`\) else \(`,
  'set "_prog=node"',
  SHIM_PATHEXT,
  String.raw`\)`,
];

const compileShimLayout = (lines) => new RegExp(`^(?:@?echo off\\n)?${lines.join('\\n')}$`, 'i');

// Known `cmd-shim` layouts (single-line, legacy IF/ELSE, modern & v3.0.3 `:find_dp0`),
// matched whole-file so custom batch flow (e.g. `CALL setup`, `NODE_PATH`) stays on cmd.exe.
const CMD_SHIM_LAYOUTS = [
  compileShimLayout([
    String.raw`${SHIM_NODE}[ \t]+${SHIM_SCRIPT}[ \t]+%\*` +
      String.raw`(?:[ \t]*&[ \t]*@?exit[ \t]+/b[ \t]+%errorlevel%)?`,
  ]),
  compileShimLayout([
    String.raw`@?if exist "${SHIM_DP0}node\.exe" \(`,
    String.raw`${SHIM_NODE}[ \t]+${SHIM_SCRIPT}[ \t]+%\*`,
    String.raw`\) else \(`,
    String.raw`(?:@?setlocal\n|${SHIM_PATHEXT}\n)*${SHIM_NODE}[ \t]+"${SHIM_DP0}\1"[ \t]+%\*`,
    String.raw`\)`,
  ]),
  compileShimLayout([
    'goto start',
    ...SHIM_FIND_DP0,
    ':start',
    ...SHIM_PROG_SETUP,
    String.raw`${SHIM_PROG_EXEC}(?:\ngoto :eof|\nexit /b %errorlevel%)?`,
  ]),
  compileShimLayout([...SHIM_PROG_SETUP, SHIM_PROG_EXEC, 'goto :eof', ...SHIM_FIND_DP0]),
];

// `allowDirect` admits pinned interpreters (`#!/usr/bin/node`) for Windows shim targets;
// POSIX keeps those with the OS so `PATH`-resolved node stays authoritative.
function hasNodeShebang(file, { allowDirect = false } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(256);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytes < 2 || buf[0] !== 0x23 || buf[1] !== 0x21) return false;
    const head = buf.subarray(0, bytes);
    const newline = head.indexOf(0x0a);
    // A truncated first line could hide interpreter flags further down.
    if (newline === -1 && bytes === buf.length) return false;
    const line = head.subarray(0, newline === -1 ? bytes : newline).toString('utf8');
    if (line.includes('\0')) return false;
    const [interpreter, ...args] = line.slice(2).trim().split(/\s+/);
    if (interpreter === '/usr/bin/env') {
      const command = args[0] === '-S' ? args.slice(1) : args;
      // Interpreter flags change Node's behavior, so leave those shims to the launcher.
      return command.length === 1 && command[0] === 'node';
    }
    if (!allowDirect || !interpreter.startsWith('/') || args.length > 0) return false;
    const base = path.posix.basename(interpreter);
    return base === 'node' || base === 'node.exe';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Returns the Node script a plain cmd-shim launches, or null to keep using cmd.exe.
function unwrapNodeCmdShim(binary) {
  let fd;
  try {
    fd = fs.openSync(binary, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    // Only trust complete shims: a truncated read could hide later commands.
    if (bytes === buf.length) return null;
    const lines = buf.subarray(0, bytes).toString('utf8').split(/\r?\n/);
    const shim = lines.map((line) => line.trim()).filter(Boolean);
    const layout = CMD_SHIM_LAYOUTS.reduce((hit, re) => hit ?? re.exec(shim.join('\n')), null);
    if (!layout) return null;
    const scriptPath = path.resolve(path.dirname(binary), layout[1].replaceAll('\\', '/'));
    if (!fs.statSync(scriptPath).isFile()) return null;
    const ext = path.extname(scriptPath);
    if (/\.(?:mjs|cjs|js)$/i.test(ext)) return scriptPath;
    return ext === '' && hasNodeShebang(scriptPath, { allowDirect: true }) ? scriptPath : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function quoteCmdArg(value) {
  const str = String(value);
  if (str.length === 0) return '""';
  if (!/[\s"&|<>()^%!;,=]/.test(str)) return str;
  const escaped = str.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  return `"${escaped.replaceAll('%', '"^%"')}"`;
}

export function buildSpawnCommand(binary, args, platform = process.platform, env = process.env) {
  if (/\.(mjs|cjs|js)$/i.test(binary)) {
    return { cmd: process.execPath, args: [binary, ...args], windowsVerbatimArguments: false };
  }
  if (/\.(cmd|bat)$/i.test(binary)) {
    const scriptPath = unwrapNodeCmdShim(binary);
    if (scriptPath) {
      return {
        cmd: process.execPath,
        args: [scriptPath, ...args],
        windowsVerbatimArguments: false,
      };
    }
    if (platform === 'win32') {
      const cmdLine = [binary, ...args].map(quoteCmdArg).join(' ');
      return {
        cmd: process.env.ComSpec || 'cmd.exe',
        args: ['/d', '/s', '/c', `"${cmdLine}"`],
        windowsVerbatimArguments: true,
      };
    }
  }
  if (
    platform !== 'win32' &&
    binary &&
    path.isAbsolute(binary) &&
    !whichBinary('node', env, platform) &&
    isExecutableFile(binary, { allowNodeScript: false, platform }) &&
    hasNodeShebang(binary)
  ) {
    return { cmd: process.execPath, args: [binary, ...args], windowsVerbatimArguments: false };
  }
  return { cmd: binary, args, windowsVerbatimArguments: false };
}

export function probeTargetVersion(binary) {
  if (!binary) return null;
  try {
    const spawnCmd = buildSpawnCommand(binary, ['--version']);
    const r = spawnSync(spawnCmd.cmd, spawnCmd.args, {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      windowsVerbatimArguments: Boolean(spawnCmd.windowsVerbatimArguments),
    });
    if (r.error || r.status !== 0) return null;
    const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
    return text.split('\n')[0]?.trim() || null;
  } catch {
    return null;
  }
}

export function discoverAllTargets() {
  const result = {};
  for (const [id, spec] of Object.entries(CANDIDATE_SPECS)) {
    const { binary, selection } = resolveTarget(id);
    const installed = !!binary && isExecutableFile(binary);
    result[id] = {
      id,
      phase: spec.phase,
      driverReady: spec.phase === 1,
      installed,
      selection,
      binary: installed ? binary : null,
      version: installed ? probeTargetVersion(binary) : null,
    };
  }
  return result;
}
