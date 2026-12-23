import fs from 'node:fs';
import { assertWritableOutputPath } from '../runtime/file-io.mjs';
import {
  DEFAULT_ASK_TIMEOUT,
  DEFAULT_SEND_TIMEOUT,
  die,
  MAX_BACKGROUND_TIMEOUT,
  MAX_INLINE_BYTES,
  parseValidSendTimeout,
} from '../runtime/jobs/contract.mjs';
import { PACKAGE_VERSION } from '../runtime/targets/package-bin.mjs';
import { listActiveTargetIds } from '../runtime/targets/catalog.mjs';
import { TARGET_EFFORTS } from '../runtime/targets/config.mjs';

const VALUE_FLAGS = new Set([
  '--to',
  '--id',
  '--job',
  '--model',
  '--effort',
  '--timeout',
  '--prompt',
  '--prompt-file',
  '--extra-rounds',
  '--host',
  '--config',
  '--output',
  '--param',
]);

const REPEATABLE_VALUE_FLAGS = new Set(['--param']);

const BOOL_FLAGS = new Set([
  '--readonly',
  '--foreground',
  '--restricted',
  '--unrestricted',
  '--full-access',
  '--raw',
  '--last',
  '--stdin',
  '--json',
  '--wait',
  '--markdown',
  '--force',
  '--init',
  '--global',
  '--workspace',
  '--trajectory',
  '--no-codex-cli',
  '--check',
  '--ping',
  '--offline',
  '--help',
  '-h',
  '--version',
  '-v',
]);

const BOOL_FLAG_ALIASES = {
  '-h': 'help',
  '--help': 'help',
  '-v': 'version',
  '--version': 'version',
  '--no-codex-cli': 'noCodexCli',
  '--full-access': 'unrestricted',
  '--unrestricted': 'unrestricted',
};

const VALUE_FLAG_ALIASES = {
  '--prompt-file': 'promptFile',
  '--extra-rounds': 'extraRounds',
  '--job': 'id',
};

function assignBoolFlag(opts, token) {
  const key = BOOL_FLAG_ALIASES[token] || token.slice(2);
  opts[key] = true;
}

function assignValueFlag(opts, flag, val) {
  const key = VALUE_FLAG_ALIASES[flag] || flag.slice(2);
  if (REPEATABLE_VALUE_FLAGS.has(flag)) {
    if (!Array.isArray(opts[key])) opts[key] = [];
    opts[key].push(val);
    return;
  }
  opts[key] = val;
}

function tryConsumeInlineValueFlag(opts, token) {
  if (!token.startsWith('--') || !token.includes('=')) return false;
  const eq = token.indexOf('=');
  const flag = token.slice(0, eq);
  if (!VALUE_FLAGS.has(flag)) return false;
  assignValueFlag(opts, flag, token.slice(eq + 1));
  return true;
}

const OUTPUT_SUBCMDS = new Set(['send', 'continue', 'restart', 'ask', 'wait', 'result']);
const WAIT_REQUIRED_OUTPUT_SUBCMDS = new Set(['send', 'continue', 'restart']);

function validateOutputFlag(subcmd, opts) {
  if (opts.output === undefined || opts.help || opts.version) return;
  if (!String(opts.output).trim()) die('--output requires a non-empty file path');
  if (!OUTPUT_SUBCMDS.has(subcmd)) {
    die(`--output is not supported on ${subcmd || 'this command'}`);
  }
  if (opts.json) die('cannot combine `--output` and `--json`');
  if (WAIT_REQUIRED_OUTPUT_SUBCMDS.has(subcmd) && !opts.wait) {
    die(`--output requires --wait on ${subcmd}`);
  }
}

export function validateOutputPath(outputPath) {
  if (outputPath === undefined || outputPath === null) return;
  try {
    assertWritableOutputPath(outputPath);
  } catch (err) {
    die(err.message);
  }
}

export function parseCliArgs(argv) {
  const opts = { _: [] };
  const hasSubcmd = argv.length > 0 && !argv[0].startsWith('-');
  const subcmd = hasSubcmd ? argv[0] : null;
  let i = hasSubcmd ? 1 : 0;

  while (i < argv.length) {
    const token = argv[i];
    if (token === '--') {
      opts._.push(...argv.slice(i + 1));
      break;
    }
    if (BOOL_FLAGS.has(token)) {
      assignBoolFlag(opts, token);
      i += 1;
      continue;
    }
    if (VALUE_FLAGS.has(token)) {
      if (i + 1 >= argv.length) die(`${token} requires a value`);
      assignValueFlag(opts, token, argv[i + 1]);
      i += 2;
      continue;
    }
    if (tryConsumeInlineValueFlag(opts, token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) {
      die(`unknown flag "${token}" (pass task text via --prompt, --prompt-file, or --stdin)`);
    }
    opts._.push(token);
    i += 1;
  }
  if (opts.extraRounds !== undefined && (subcmd !== 'flow' || opts._[0] !== 'continue')) {
    die('--extra-rounds is only available on flow continue');
  }
  const flowSub = subcmd === 'flow' ? opts._[0] || '' : '';
  if (
    opts.param !== undefined &&
    (subcmd !== 'flow' || ['list', 'info', 'trace', 'spawn', 'continue'].includes(flowSub))
  ) {
    die('--param is only available when launching `cospan flow <name|path>`');
  }
  validateOutputFlag(subcmd, opts);
  return { subcmd, opts };
}

export function validatePermissionsFlags(opts) {
  if (opts.restricted && opts.unrestricted) {
    die('cannot combine `--restricted` and `--unrestricted`');
  }
}

function loadRawPromptText(opts) {
  if (opts.prompt !== undefined) return String(opts.prompt);
  if (opts.promptFile !== undefined) {
    try {
      return fs.readFileSync(opts.promptFile, 'utf8');
    } catch (err) {
      die(`cannot read --prompt-file "${opts.promptFile}": ${err.message}`);
    }
  }
  return fs.readFileSync(0, 'utf8');
}

export function readTaskPrompt(opts) {
  const sources = [
    opts.prompt !== undefined,
    opts.promptFile !== undefined,
    Boolean(opts.stdin),
  ].filter(Boolean).length;
  if (sources === 0) {
    die(
      'task prompt required: pass exactly one of ' +
        '`--prompt <text>`, `--prompt-file <path>`, or `--stdin`'
    );
  }
  if (sources > 1) {
    die('ambiguous prompt source: pass only ONE of `--prompt`, `--prompt-file`, or `--stdin`');
  }
  const text = loadRawPromptText(opts);
  if (!text.trim()) die('task prompt cannot be empty');
  if (Buffer.byteLength(text, 'utf8') > MAX_INLINE_BYTES) {
    die(
      `task prompt exceeds ${MAX_INLINE_BYTES} bytes ceiling; ` +
        'reference files in the workspace instead of inlining them.'
    );
  }
  return text;
}

export function validateSendTimeout(rawTimeout, fallback = DEFAULT_SEND_TIMEOUT) {
  try {
    return parseValidSendTimeout(rawTimeout, fallback);
  } catch (err) {
    const cliMsg = err.message
      .replace(/^invalid timeout /u, 'invalid --timeout ')
      .replace(/^timeout /u, '--timeout ');
    die(cliMsg);
  }
}

export function pickExplicitPermission(opts, fallback = null) {
  if (opts.restricted) return 'restricted';
  if (opts.unrestricted) return 'unrestricted';
  return fallback;
}

function formatHelpEffortLines() {
  return [
    'Supported --effort values per target:',
    ...Object.entries(TARGET_EFFORTS).map(([id, { values, qualifier }]) => {
      const note = qualifier ? ` (${qualifier.replaceAll('`', '')})` : '';
      return `  ${id}: ${values.join('|')}${note}`;
    }),
  ];
}

export function printHelp() {
  const targetChoices = listActiveTargetIds().join('|');
  const lines = [
    `cospan v${PACKAGE_VERSION} — Persona-free point-to-point cross-harness ` +
      'headless session primitive',
    '',
    'Usage:',
    `  cospan send --to <${targetChoices}> [--readonly] [--restricted|--unrestricted]`,
    '    [--wait] [--raw] [--model <id>] [--effort <lvl>] [--timeout <dur>] [--output <p>]',
    '    [--config <path>] (--prompt <t> | --prompt-file <p> | --stdin)',
    `  cospan ask  --to <${targetChoices}> [--restricted|--unrestricted]`,
    '    [--model <id>] [--effort <lvl>] [--timeout <dur>] [--output <p>] [--config <path>]',
    '    (--prompt <t> | --prompt-file <p> | --stdin)',
    '  cospan continue (--id <job-id> | --last [--to <target>]) [--wait] [--output <p>]',
    '    [--restricted|--unrestricted] [--timeout <dur>] [--model <id>] [--effort <lvl>]',
    '    (--prompt <t> | --prompt-file <p> | --stdin)',
    '  cospan wait [<job-id>...] [--timeout <dur>] [--output <p>]',
    '  cospan observe [<job-id>]',
    '  cospan result [<job-id>] [--output <p>]',
    '  cospan cancel <job-id>',
    '  cospan restart <job-id> [--wait] [--timeout <dur>] [--output <p>]',
    '  cospan status [<job-id>]',
    '  cospan flow <name|path> [--param <k=v>...] [--wait] [--foreground]',
    '    [--restricted|--unrestricted] [--timeout <dur>] [--config <path>] [--json]',
    '    (--prompt <t> | --prompt-file <p> | --stdin)',
    '    (`--restricted` propagates restricted target permissions across child harness turns)',
    '  cospan flow continue <flow-id> [--extra-rounds <n>] [--timeout <dur>]',
    '    [--prompt <guidance> | --prompt-file <path> | --stdin] [--wait | --foreground | --json]',
    '    (resume a halted or failed flow under the same flow ID, reusing completed steps)',
    '  cospan flow list [--json] | info <name|path> [--json] | trace [<id>] [--markdown|--json]',
    '  cospan flow spawn <worker> [--timeout <dur>] [--json]',
    '    (--prompt <t> | --prompt-file <p> | --stdin)',
    '  cospan config [--init [--global | --workspace | --trajectory] [--force]]',
    '    [--config <path>] [--json]',
    '  cospan doctor [--check] [--ping] [--offline] [--json]',
    '  cospan install [--host all|agy|codex] [--force] [--no-codex-cli] [--json]',
    '',
    ...formatHelpEffortLines(),
    '',
    'Timeouts:',
    `  send / continue / restart: default ${DEFAULT_SEND_TIMEOUT}, ` +
      `max ${MAX_BACKGROUND_TIMEOUT} per turn (resume longer runs with \`continue\`)`,
    `  ask: default ${DEFAULT_ASK_TIMEOUT} | ` +
      `flow: default ${MAX_BACKGROUND_TIMEOUT}, max ${MAX_BACKGROUND_TIMEOUT}`,
    '',
    'Exit codes for `wait` / `--wait` / `status <id>`:',
    '  0 = done | 2 = running | 3 = error/crashed | 4 = canceled | 5 = attention (resumable)',
    '',
  ];
  process.stdout.write(lines.join('\n'));
}
