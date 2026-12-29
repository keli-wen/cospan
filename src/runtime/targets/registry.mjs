import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readTextRetry, replaceFile } from '../file-io.mjs';
import { getTargetSpec, listActiveTargetSpecs, TARGET_CATALOG } from './catalog.mjs';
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

function resolveWithExts(
  stem,
  platform,
  exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''],
  accept
) {
  for (const ext of exts) {
    const full = stem + ext;
    if (isExecutableFile(full, { platform }) && (accept?.(full) ?? true)) return full;
  }
  return null;
}

function envValue(env, key, platform) {
  if (platform !== 'win32' || env === process.env || env[key] !== undefined) return env[key];
  // Windows process.env ignores case, but plain copies of it do not.
  const name = Object.keys(env).find((k) => k.toUpperCase() === key);
  return name && env[name];
}

function whichBinary(binName, env, platform, exts, accept) {
  const pathEnv = envValue(env, 'PATH', platform) ?? '';
  const windows = platform === 'win32';
  for (const rawDir of pathEnv.split(windows ? ';' : ':')) {
    const dir = (windows ? rawDir.trim() : rawDir).replace(/^"|"$/g, '');
    if (!dir) continue;
    const found = resolveWithExts(path.resolve(dir, binName), platform, exts, accept);
    if (found) return found;
  }
  return null;
}

function fallbackCandidates(discovery, platform, env) {
  const home =
    envValue(env, platform === 'win32' ? 'USERPROFILE' : 'HOME', platform) || os.homedir();
  const getEnv = (key) => envValue(env, key, platform);
  if (platform !== 'win32') {
    return discovery.posixFallbacks?.(home, { getEnv }) ?? [];
  }
  const appData = envValue(env, 'APPDATA', platform) || path.join(home, 'AppData', 'Roaming');
  const localAppData =
    envValue(env, 'LOCALAPPDATA', platform) || path.join(home, 'AppData', 'Local');
  return [
    ...(discovery.winFallbacks?.(home, { appData, localAppData, getEnv }) ?? []),
    path.join(appData, 'npm', discovery.binName),
    path.join(home, '.local', 'bin', discovery.binName),
    ...(discovery.winProgramSubpath
      ? [path.join(localAppData, 'Programs', ...discovery.winProgramSubpath)]
      : []),
  ];
}

export function resolveTarget(
  id,
  { env = process.env, platform = process.platform, catalog = TARGET_CATALOG } = {}
) {
  const missing = { binary: null, selection: null };
  const targetSpec = getTargetSpec(id, catalog);
  if (!targetSpec?.discovery) return missing;
  const { discovery } = targetSpec;
  const override = discovery.envVar ? envValue(env, discovery.envVar, platform) : undefined;
  if (override) return { binary: override, selection: 'env' };

  const saved = loadTargets()?.[targetSpec.id];
  if (saved?.pinned === true && isExecutableFile(saved.binary, { platform })) {
    return { binary: saved.binary, selection: 'pinned' };
  }
  return resolveAutomaticTarget(targetSpec, saved, env, platform) ?? missing;
}

function resolveAutomaticTarget({ id, discovery }, saved, env, platform) {
  const accept = id === 'pi' && platform === 'win32' ? isAutomaticPiCandidate : undefined;
  const fromPath = whichBinary(discovery.binName, env, platform, undefined, accept);
  if (fromPath) return { binary: fromPath, selection: 'path' };

  for (const stem of fallbackCandidates(discovery, platform, env)) {
    const binary = resolveWithExts(stem, platform, undefined, accept);
    if (binary) return { binary, selection: 'fallback' };
  }
  // GUI hosts may not inherit a shell's version-manager PATH.
  if (
    saved?.pinned !== true &&
    isExecutableFile(saved?.binary, { platform }) &&
    (accept?.(saved.binary) ?? true)
  ) {
    return { binary: saved.binary, selection: 'remembered' };
  }
  return null;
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

// Whole-file match for the official install.ps1 launcher, including its optional Node setup.
const PI_MANAGED_SHIM = compileShimLayout([
  '@?setlocal',
  'SET "node=node"',
  String.raw`(?:IF EXIST "%LOCALAPPDATA%\\pi-node\\current\\node\.exe" ` +
    String.raw`SET "node=%LOCALAPPDATA%\\pi-node\\current\\node\.exe"\n)?` +
    String.raw`"%node%" "%~dp0(pi-launcher\.js)" %\*`,
  'SET "pi_exit_code=%ERRORLEVEL%"',
  String.raw`IF "%pi_exit_code%"=="9009" \(`,
  String.raw`IF "%node%"=="node" \(`,
  String.raw`"%SystemRoot%\\System32\\where\.exe" /Q node`,
  'IF ERRORLEVEL 1 GOTO node_missing',
  String.raw`\) ELSE IF NOT EXIST "%node%" GOTO node_missing`,
  String.raw`\)`,
  'EXIT /B %pi_exit_code%',
  ':node_missing',
  String.raw`ECHO Pi could not find Node\.js\. Install Node\.js [\d.]+ or newer, ` +
    String.raw`or rerun the installer at https://pi\.dev\. 1>&2`,
  'EXIT /B %pi_exit_code%',
]);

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

function readCmdShim(binary) {
  let fd;
  try {
    fd = fs.openSync(binary, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    // Only trust complete shims: a truncated read could hide later commands.
    if (bytes === buf.length) return null;
    const lines = buf.subarray(0, bytes).toString('utf8').split(/\r?\n/);
    return lines
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function isPiCmd(binary) {
  return path.basename(binary).toLowerCase() === 'pi.cmd';
}

function isAutomaticPiCandidate(binary) {
  if (!isPiCmd(binary)) return true;
  const shim = readCmdShim(binary);
  if (shim === null) return false;
  return (
    !PI_MANAGED_SHIM.test(shim) ||
    isExecutableFile(path.resolve(path.dirname(binary), 'pi-launcher.js'), { platform: 'win32' })
  );
}

// Resolve known Node launcher layouts. Leave custom batch control flow to cmd.exe.
function unwrapNodeCmdShim(binary, platform, env) {
  const shim = readCmdShim(binary);
  if (!shim) return null;
  const isWindowsPi = platform === 'win32' && isPiCmd(binary);
  const managed = isWindowsPi ? PI_MANAGED_SHIM.exec(shim) : null;
  if (managed) {
    const script = path.resolve(path.dirname(binary), managed[1]);
    return isExecutableFile(script, { platform })
      ? { script, node: resolveManagedPiNode(shim, env) }
      : null;
  }
  try {
    const layout = CMD_SHIM_LAYOUTS.reduce((hit, re) => hit ?? re.exec(shim), null);
    if (!layout) return null;
    const scriptPath = path.resolve(path.dirname(binary), layout[1].replaceAll('\\', '/'));
    if (!fs.statSync(scriptPath).isFile()) return null;
    const ext = path.extname(scriptPath);
    const isNodeScript =
      /\.(?:mjs|cjs|js)$/i.test(ext) ||
      (ext === '' && hasNodeShebang(scriptPath, { allowDirect: true }));
    if (!isNodeScript) return null;
    const node = isWindowsPi
      ? resolvePiNode(env, path.resolve(path.dirname(binary), 'node.exe'))
      : process.execPath;
    return { script: scriptPath, node };
  } catch {
    return null;
  }
}

function resolveManagedPiNode(shim, env) {
  const appData = envValue(env, 'LOCALAPPDATA', 'win32');
  const standalone =
    appData && /^IF EXIST "%LOCALAPPDATA%/im.test(shim)
      ? path.join(appData, 'pi-node', 'current', 'node.exe')
      : null;
  return resolvePiNode(env, standalone);
}

function resolvePiNode(env, preferred) {
  if (isExecutableFile(preferred, { platform: 'win32' })) return preferred;
  return whichBinary('node', env, 'win32', ['.exe']) || process.execPath;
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
    const launcher = unwrapNodeCmdShim(binary, platform, env);
    if (launcher) {
      return {
        cmd: launcher.node,
        args: [launcher.script, ...args],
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

export function discoverAllTargets({
  catalog = TARGET_CATALOG,
  env = process.env,
  platform = process.platform,
} = {}) {
  const result = {};
  for (const spec of listActiveTargetSpecs(catalog)) {
    const { binary, selection } = resolveTarget(spec.id, { env, platform, catalog });
    const installed = !!binary && isExecutableFile(binary, { platform });
    result[spec.id] = {
      id: spec.id,
      support: spec.support,
      skill: spec.skill,
      installed,
      selection,
      binary: installed ? binary : null,
      version: installed ? probeTargetVersion(binary) : null,
    };
  }
  return result;
}
