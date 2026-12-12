import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cospanHomeDir, targetsFilePath } from './config.mjs';

export function loadPinnedTargets() {
  try {
    const parsed = JSON.parse(fs.readFileSync(targetsFilePath(), 'utf8'));
    return parsed?.targets && typeof parsed.targets === 'object' ? parsed.targets : {};
  } catch {
    return {};
  }
}

export function savePinnedTargets(targets) {
  const dir = cospanHomeDir();
  fs.mkdirSync(dir, { recursive: true });
  const payload = {
    updated_at: new Date().toISOString(),
    targets,
  };
  fs.writeFileSync(targetsFilePath(), JSON.stringify(payload, null, 2) + '\n');
  return targetsFilePath();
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
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
      path.join(home, '.local', 'bin', 'dsh'),
      '/opt/homebrew/bin/dsh',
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
};

function isExecutableFile(filePath, { allowNodeScript = true } = {}) {
  if (!filePath) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (allowNodeScript && /\.(mjs|cjs|js)$/i.test(filePath)) return true;
    if (process.platform !== 'win32') fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveWithExts(stem, platform = process.platform) {
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const ext of exts) {
    const full = stem + ext;
    if (isExecutableFile(full)) return full;
  }
  return null;
}

function whichBinary(binName, env = process.env, platform = process.platform) {
  const pathEnv = env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const rawDir of dirs) {
    const dir = rawDir.replace(/^"|"$/g, '');
    const found = resolveWithExts(path.join(dir, binName), platform);
    if (found) return found;
  }
  return null;
}

function fallbackCandidates(spec, platform = process.platform) {
  const home = platform === 'win32' ? process.env.USERPROFILE || os.homedir() : os.homedir();
  if (platform !== 'win32') return spec.posixFallbacks(home);
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return [
    ...(spec.winFallbacks ? spec.winFallbacks(home) : []),
    path.join(appData, 'npm', spec.binName),
    path.join(home, '.local', 'bin', spec.binName),
    path.join(localAppData, 'Programs', ...spec.winProgramSubpath),
  ];
}

export function resolveTargetBinary(targetId) {
  const spec = CANDIDATE_SPECS[targetId];
  if (!spec) return null;

  const fromEnv = process.env[spec.envVar];
  if (fromEnv) return fromEnv;

  const pinned = loadPinnedTargets()[targetId]?.binary;
  if (pinned && isExecutableFile(pinned)) return pinned;

  const fromPath = whichBinary(spec.binName);
  if (fromPath) return fromPath;

  for (const stem of fallbackCandidates(spec)) {
    const found = resolveWithExts(stem);
    if (found) return found;
  }
  return null;
}

const NODE_SCRIPT_EXT = /\.(?:mjs|cjs|js)$/i;

function hasNodeShebang(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(256);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytes < 2 || buf[0] !== 0x23 || buf[1] !== 0x21) return false;
    const prefix = buf.subarray(0, bytes);
    const newline = prefix.indexOf(0x0a);
    if (newline === -1 && bytes === buf.length) return false;
    const line = prefix.subarray(0, newline === -1 ? bytes : newline).toString('utf8');
    if (line.includes('\0')) return false;
    const [interpreter, ...args] = line.slice(2).trim().split(/\s+/);
    const base = (token) =>
      path
        .basename(token)
        .replace(/\.exe$/i, '')
        .toLowerCase();
    // Leave shebangs with interpreter flags to the original launcher.
    if (base(interpreter) === 'node') return args.length === 0;
    if (base(interpreter) !== 'env') return false;
    const command = args[0] === '-S' ? args.slice(1) : args;
    return command.length === 1 && base(command[0]) === 'node';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function resolveShimScript(binary, rel) {
  const scriptPath = path.resolve(path.dirname(binary), rel);
  try {
    if (!fs.statSync(scriptPath).isFile()) return null;
  } catch {
    return null;
  }
  const ext = path.extname(scriptPath);
  return NODE_SCRIPT_EXT.test(ext) || (ext === '' && hasNodeShebang(scriptPath))
    ? scriptPath
    : null;
}

const NPM_BOILERPLATE_PREFIX =
  /^endlocal\s*&\s*goto\s+#_undefined_#\s+2>\s*nul\s*\|\|\s*title\s+%comspec%\s*&/i;
const SHIM_BOILERPLATE_PATTERNS = [
  /^echo\s+off$/i,
  /^rem(?:\s+[^&|<>^()]*)?$/i,
  /^goto\s+[\w-]+$/i,
  /^:[\w-]+$/,
  /^setlocal(?:\s+(?:enable|disable)(?:extensions|delayedexpansion))*$/i,
  /^endlocal$/i,
  /^exit\s+\/b(?:\s+(?:\d+|%errorlevel%))?$/i,
  /^call\s+:[\w-]+$/i,
  /^if\s+exist\s+"(?:%~dp0|%dp0%)[\\/]*node\.exe"\s*\($/i,
  /^set\s+(?:dp0=%~dp0|"dp0=%~dp0")$/i,
  /^set\s+(?:pathext=%pathext:;\.js;=;%|"pathext=%pathext:;\.js;=;%")$/i,
  /^\)\s*else\s*\(\s*$/i,
  /^\)$/,
];

function tokenizeCmdSegment(segment) {
  const tokens = [];
  let current = '';
  let quoted = false;
  let started = false;
  for (const ch of segment) {
    if (ch === '"') {
      quoted = !quoted;
      started = true;
      continue;
    }
    if (!quoted && /\s/.test(ch)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += ch;
    started = true;
  }
  if (quoted) return null;
  if (started) tokens.push(current);
  return tokens;
}

function readShimInvocation(text) {
  let nodeProgram = '';
  let command = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^@\s*/, '');
    if (!line || SHIM_BOILERPLATE_PATTERNS.some((pattern) => pattern.test(line))) continue;
    const assignment = /^set\s+(?:"_prog=([^"]+)"|_prog=(?:"([^"]+)"|(\S+)))$/i.exec(line);
    if (assignment) {
      nodeProgram = assignment[1] ?? assignment[2] ?? assignment[3];
      if (!isNodeProgramToken(nodeProgram)) return null;
      continue;
    }
    if (command !== null || !line.includes('%*')) return null;
    command = line;
  }
  return command ? { command, nodeProgram } : null;
}

function isNodeProgramToken(token, nodeProgram = '') {
  const program = /^%_prog%$/i.test(token) ? nodeProgram : token;
  return /^(?:node(?:\.exe)?|(?:%~dp0|%dp0%)[\\/]*node\.exe)$/i.test(program);
}

function shimScriptRel(token) {
  const match = /^(?:%~dp0|%dp0%)[\\/]*([^\\/].*)$/i.exec(token);
  if (!match || /[%!:]/.test(match[1])) return null;
  return match[1].replaceAll('\\', '/');
}

function parseShimCommand(command, nodeProgram) {
  const invocation = /^(.+?)\s+%\*(?:\s*&\s*@?exit\s+\/b\s+%errorlevel%)?$/i.exec(command);
  if (!invocation) return null;
  const head = invocation[1].replace(NPM_BOILERPLATE_PREFIX, '').trim();
  if (/[&|<>^]/.test(head)) return null;
  const tokens = tokenizeCmdSegment(head);
  if (!tokens || tokens.length < 2) return null;
  const [program, ...nodeArgs] = tokens;
  if (!isNodeProgramToken(program, nodeProgram)) return null;
  const rel = shimScriptRel(nodeArgs.pop());
  if (!rel || !nodeArgs.every((arg) => arg.startsWith('-') && !/[%!]/.test(arg))) return null;
  return { rel, nodeArgs };
}

function unwrapNodeCmdShim(binary) {
  let fd;
  try {
    fd = fs.openSync(binary, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    // Require the whole shim so a truncated read cannot hide other commands.
    if (bytes === buf.length) return null;
    const invocation = readShimInvocation(buf.subarray(0, bytes).toString('utf8'));
    if (!invocation) return null;
    const parsed = parseShimCommand(invocation.command, invocation.nodeProgram);
    if (!parsed) return null;
    const scriptPath = resolveShimScript(binary, parsed.rel);
    return scriptPath ? { scriptPath, nodeArgs: parsed.nodeArgs } : null;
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

function hasEnvNodeShebang(binary) {
  if (!isExecutableFile(binary, { allowNodeScript: false })) return false;
  let fd;
  try {
    fd = fs.openSync(binary, 'r');
    const buf = Buffer.alloc(256);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytes < 2 || buf[0] !== 0x23 || buf[1] !== 0x21) return false;
    const prefix = buf.subarray(0, bytes);
    if (bytes === buf.length && !prefix.includes(0x0a)) return false;
    const firstLine = prefix.toString('utf8').split(/\r?\n/, 1)[0];
    return /^#!\s*\/usr\/bin\/env(?:\s+-S)?\s+node\s*$/.test(firstLine);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function buildSpawnCommand(binary, args, platform = process.platform, env = process.env) {
  if (/\.(mjs|cjs|js)$/i.test(binary)) {
    return { cmd: process.execPath, args: [binary, ...args], windowsVerbatimArguments: false };
  }
  if (/\.(cmd|bat)$/i.test(binary)) {
    const unwrapped = unwrapNodeCmdShim(binary);
    if (unwrapped) {
      return {
        cmd: process.execPath,
        args: [...unwrapped.nodeArgs, unwrapped.scriptPath, ...args],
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
    hasEnvNodeShebang(binary)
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
    const binary = resolveTargetBinary(id);
    const installed = !!binary && isExecutableFile(binary);
    result[id] = {
      id,
      phase: spec.phase,
      driverReady: spec.phase === 1,
      installed,
      binary: installed ? binary : null,
      version: installed ? probeTargetVersion(binary) : null,
    };
  }
  return result;
}
