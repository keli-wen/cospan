import path from 'node:path';

/**
 * Authoritative registration for every target CLI harness in Cospan.
 *
 * All target IDs, discovery rules, config defaults/mappings/shortcuts/efforts,
 * CLI `--help` contract probes, MCP metadata, CLI help, Flow validation, and
 * dedicated vs. shared `delegate` skill generation derive from this catalog.
 *
 * Orthogonal dimensions:
 * - `availability`: `'implemented'` | `'unimplemented'` (unimplemented targets stay hidden)
 * - `support`: `'core'` (proactive compatibility checks) | `'best-effort'` (issue-driven)
 * - `skill`: `'dedicated'` (own skill directory) | `'shared'` (routed via shared `delegate` skill)
 */
function piManagedBin(home, getEnv, { windows = false } = {}) {
  let agentDir = getEnv('PI_CODING_AGENT_DIR')?.trim() || path.join(home, '.pi', 'agent');
  if (agentDir === '~' || agentDir.startsWith('~/') || (windows && agentDir.startsWith('~\\'))) {
    agentDir = path.join(home, agentDir.slice(2));
  }
  return path.resolve(agentDir, 'bin', 'pi');
}

function piNpmPrefixBins(getEnv, ...parts) {
  const prefix = getEnv('NPM_CONFIG_PREFIX')?.trim();
  return prefix ? [path.resolve(prefix, ...parts, 'pi')] : [];
}

export const TARGET_CATALOG = Object.freeze([
  {
    id: 'agy',
    displayName: 'Google Antigravity CLI',
    availability: 'implemented',
    support: 'core',
    skill: 'dedicated',
    discovery: {
      envVar: 'AGY_BIN',
      binName: 'agy',
      winProgramSubpath: ['Antigravity', 'bin', 'agy'],
      posixFallbacks: (home) => [
        path.join(home, '.local', 'bin', 'agy'),
        '/opt/homebrew/bin/agy',
        '/usr/local/bin/agy',
      ],
      installHint:
        'AGY CLI was not found. Install it from https://antigravity.google/docs/cli/install ' +
        'and verify with `agy --version`.',
    },
    config: {
      defaults: {
        model: 'gemini-helium-medium',
        askModel: 'gemini-helium-medium',
        effort: 'medium',
      },
      mappings: {
        'gemini-4-neon': 'gemini-4-neon-medium',
        neon: 'gemini-4-neon-medium',
        'gemini-4-carbon': 'gemini-4-carbon-medium',
        carbon: 'gemini-4-carbon-medium',
        'gemini-helium': 'gemini-helium-medium',
        helium: 'gemini-helium-medium',
        'gemini-4-hydrogen': 'gemini-4-hydrogen-medium',
        hydrogen: 'gemini-4-hydrogen-medium',
        'claude-opus-5-5': 'claude-opus-5-5-medium',
        opus: 'claude-opus-5-5-medium',
        'claude-sonnet-5-5': 'claude-sonnet-5-5-medium',
        sonnet: 'claude-sonnet-5-5-medium',
      },
      modelShortcuts: ['neon', 'carbon', 'helium', 'hydrogen', 'opus', 'sonnet'],
      efforts: {
        values: ['low', 'medium', 'high', 'xhigh'],
        qualifier: '`xhigh` on `neon`, `helium`, `hydrogen`',
      },
    },
    contracts: [
      {
        args: ['--help'],
        requiredFlags: [
          '--print',
          '--model',
          '--output-format',
          '--print-timeout',
          '--add-dir',
          '--conversation',
          '--mode',
          '--dangerously-skip-permissions',
          '--sandbox',
        ],
      },
    ],
    resume: {
      supported: true,
      flag: '--conversation',
    },
    docs: {
      title: 'Google Antigravity (`agy`)',
      defaultNote: '`~/.cospan/config.json` and `<workspace>/.cospan/config.json` defaults',
      strengths:
        'Delegate repository-wide research, multimodal/large-context analysis, code review, ' +
        'or implementation tasks to Google Antigravity CLI.',
      selfNote:
        ' Use when you need explicit `--model` or `--effort` selection not exposed by ' +
        'built-in subagents, or a detached cospan session.',
    },
  },
  {
    id: 'codex',
    displayName: 'OpenAI Codex CLI',
    availability: 'implemented',
    support: 'core',
    skill: 'dedicated',
    discovery: {
      envVar: 'CODEX_BIN',
      binName: 'codex',
      winProgramSubpath: ['Codex', 'bin', 'codex'],
      posixFallbacks: (home) => [
        '/opt/homebrew/bin/codex',
        path.join(home, '.local', 'bin', 'codex'),
        '/usr/local/bin/codex',
        '/Applications/Codex.app/Contents/Resources/codex',
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
      ],
      installHint:
        'Codex CLI was not found. Install `@openai/codex` or Codex.app ' +
        'and verify with `codex --version`.',
    },
    config: {
      defaults: {
        model: 'gpt-6.2-sol',
        effort: 'high',
        askModel: 'gpt-6.2-sol',
        askEffort: 'low',
      },
      mappings: {
        sol: 'gpt-6.2-sol',
        terra: 'gpt-6.1-terra',
        astra: 'gpt-6.3-astra',
        luna: 'gpt-6-luna',
        spark: 'gpt-5.3-codex-spark',
      },
      modelShortcuts: ['sol', 'terra', 'astra', 'luna'],
      efforts: {
        values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
        qualifier: '`persistent` on `astra`',
      },
    },
    contracts: [
      {
        args: ['exec', '--help'],
        requiredFlags: [
          '--json',
          '--ephemeral',
          '--skip-git-repo-check',
          '--dangerously-bypass-approvals-and-sandbox',
          '--sandbox',
          '--config',
          '--model',
        ],
      },
      {
        args: ['exec', 'resume', '--help'],
        requiredFlags: [
          '--json',
          '--skip-git-repo-check',
          '--dangerously-bypass-approvals-and-sandbox',
          '--config',
          '--model',
        ],
      },
    ],
    resume: {
      supported: true,
      flag: 'exec resume',
    },
    docs: {
      title: 'OpenAI Codex (`codex`)',
      defaultNote:
        '`~/.cospan/config.json` and `<workspace>/.cospan/config.json` defaults; ' +
        'pass `inherit` to defer to Codex CLI settings',
      strengths:
        'Delegate code review, second-opinion debugging, repository research, ' +
        'scoped implementation tasks, or (only when explicitly requested via Codex) ' +
        'raster image generation/editing to OpenAI Codex CLI.',
      codexSelfNote:
        ' Use when you need explicit model/effort selection or an isolated detached ' +
        'cospan session.',
    },
  },
  {
    id: 'claude',
    displayName: 'Anthropic Claude Code CLI',
    availability: 'implemented',
    support: 'core',
    skill: 'dedicated',
    discovery: {
      envVar: 'CLAUDE_BIN',
      binName: 'claude',
      winProgramSubpath: ['claude', 'bin', 'claude'],
      posixFallbacks: (home) => [
        '/opt/homebrew/bin/claude',
        path.join(home, '.local', 'bin', 'claude'),
        '/usr/local/bin/claude',
      ],
      installHint:
        'Claude Code CLI was not found. Install `@anthropic-ai/claude-code` or ' +
        '`brew install claude` and verify with `claude --version`.',
    },
    config: {
      defaults: {
        model: 'sonnet',
        effort: 'high',
        askModel: 'sonnet',
        askEffort: 'low',
      },
      mappings: {
        sonnet: 'sonnet',
        'sonnet5.5': 'sonnet',
        'sonnet-5.5': 'sonnet',
        opus: 'opus',
        'opus5.5': 'opus',
        'opus-5.5': 'opus',
        haiku: 'haiku',
        fable: 'fable',
      },
      modelShortcuts: ['sonnet', 'opus', 'haiku', 'fable'],
      efforts: {
        values: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
    },
    contracts: [
      {
        args: ['--help'],
        requiredFlags: [
          '--print',
          '--output-format',
          '--verbose',
          '--add-dir',
          '--resume',
          '--model',
          '--effort',
          '--permission-mode',
          '--permission-prompts',
          '--dangerously-skip-permissions',
          '--restricted',
          '--disallowed-tools',
          '--no-session-persistence',
        ],
      },
    ],
    resume: {
      supported: true,
      flag: '--resume',
    },
    docs: {
      title: 'Anthropic Claude Code (`claude`)',
      defaultNote:
        '`~/.cospan/config.json` and `<workspace>/.cospan/config.json` defaults; ' +
        'pass `inherit` to use Claude Code settings default',
      strengths:
        'Delegate code review, architectural analysis, repository debugging, ' +
        'or scoped implementation tasks to Anthropic Claude Code CLI.',
    },
  },
  {
    id: 'dsh',
    displayName: 'DeepSeek Harness CLI',
    availability: 'implemented',
    support: 'core',
    skill: 'dedicated',
    discovery: {
      envVar: 'DSH_BIN',
      binName: 'dsh',
      winProgramSubpath: ['DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh'],
      posixFallbacks: (home) => [
        path.join(home, '.local', 'bin', 'dsh'),
        '/opt/homebrew/bin/dsh',
        '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
      ],
      installHint:
        'DeepSeek Harness CLI (`dsh`) was not found. ' +
        'Install DeepSeek Harness and verify with `dsh --version`.',
    },
    config: {
      defaults: {
        model: 'inherit',
        effort: 'inherit',
        askModel: 'inherit',
        askEffort: 'inherit',
        provider: 'deepseek-official',
      },
      mappings: {
        flash: 'deepseek-flash',
        'v4.1-flash': 'deepseek-flash',
        'deepseek-v4.1-flash': 'deepseek-flash',
        pro: 'deepseek-v4-pro',
        'v4-pro': 'deepseek-v4-pro',
      },
      modelShortcuts: ['flash', 'pro', 'v4.1-flash', 'v4-pro'],
      efforts: {
        values: ['off', 'low', 'high', 'max'],
      },
    },
    contracts: [
      {
        args: ['--help'],
        requiredFlags: ['--profile', '--patch'],
      },
      {
        args: ['--profile', 'headless', '--help'],
        requiredFlags: [
          '--json',
          '--session-id',
          '--permission-mode',
          '--approval-policy',
          '--add-dir',
        ],
      },
    ],
    resume: {
      supported: true,
      flag: '--session-id',
    },
    docs: {
      title: 'DeepSeek Harness (`dsh`)',
      defaultNote:
        'defaults to `inherit` so `dsh --profile headless` uses your configured ' +
        'DeepSeek Harness provider/model without overriding `~/.dsh`',
      strengths:
        'Delegate repository research, verification, second-opinion debugging, ' +
        'or implementation tasks to DeepSeek Harness CLI.',
    },
  },
  {
    id: 'grok',
    displayName: 'xAI Grok Build CLI',
    availability: 'implemented',
    support: 'core',
    skill: 'dedicated',
    discovery: {
      envVar: 'GROK_BIN',
      binName: 'grok',
      winProgramSubpath: ['Grok', 'bin', 'grok'],
      winFallbacks: (home) => [path.join(home, '.grok', 'bin', 'grok')],
      posixFallbacks: (home) => [
        path.join(home, '.grok', 'bin', 'grok'),
        path.join(home, '.local', 'bin', 'grok'),
        '/opt/homebrew/bin/grok',
        '/usr/local/bin/grok',
      ],
      installHint:
        'Grok Build CLI (`grok`) was not found. Install from https://x.ai/cli and verify with ' +
        '`grok --version`.',
    },
    config: {
      defaults: {
        model: 'inherit',
        effort: 'high',
        askModel: 'inherit',
        askEffort: 'low',
      },
      mappings: {
        build: 'grok-4.7',
        fast: 'grok-4.7-build-fast',
      },
      modelShortcuts: ['build', 'fast'],
      efforts: {
        values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
    },
    contracts: [
      {
        args: ['--help'],
        requiredFlags: [
          '--single',
          '--output-format',
          '--cwd',
          '--resume',
          '--model',
          '--reasoning-effort',
          '--permission-mode',
          '--always-approve',
          '--disallowed-tools',
          '--deny',
          '--sandbox',
        ],
      },
    ],
    resume: {
      supported: true,
      flag: '--resume',
    },
    docs: {
      title: 'xAI Grok Build (`grok`)',
      defaultNote:
        'defaults to `inherit` so `grok -p` uses your configured ' +
        'Grok Build model without overriding `~/.grok`',
      strengths:
        'Delegate repository research, fast code review, real-time web/X research and ' +
        'verification, second-opinion debugging, or scoped implementation tasks to Grok Build CLI.',
    },
  },
  {
    id: 'kiro',
    displayName: 'Kiro CLI',
    availability: 'implemented',
    support: 'best-effort',
    skill: 'shared',
    discovery: {
      envVar: 'KIRO_BIN',
      binName: 'kiro-cli',
      winFallbacks: (_home, { localAppData } = {}) =>
        localAppData ? [path.join(localAppData, 'Kiro-Cli', 'kiro-cli')] : [],
      posixFallbacks: (home) => [
        path.join(home, '.local', 'bin', 'kiro-cli'),
        '/opt/homebrew/bin/kiro-cli',
        '/usr/local/bin/kiro-cli',
      ],
      installHint:
        'Kiro CLI (`kiro-cli`) was not found. Install it from ' +
        'https://kiro.dev/docs/getting-started/installation/ and verify with `kiro-cli --version`.',
    },
    config: {
      efforts: {
        values: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
    },
    contracts: [
      {
        args: ['chat', '--help'],
        requiredFlags: [
          '--v3',
          '--no-interactive',
          '--output-format',
          '--resume-id',
          '--model',
          '--effort',
          '--trust-tools',
          '--workspace-trust',
        ],
      },
    ],
    resume: {
      supported: true,
      flag: '--resume-id',
    },
    docs: {
      title: 'Kiro CLI (`kiro`)',
      aliases: ['kiro-cli'],
      strengths:
        'Delegate repository research, code review, debugging, or scoped implementation tasks ' +
        'to local Kiro CLI (`kiro-cli`) headless sessions.',
      setupNote:
        'Install [Kiro CLI](https://kiro.dev/docs/getting-started/installation/) with V3 support, ' +
        'verify with `kiro-cli --version`, and sign in via `kiro-cli login` or `KIRO_API_KEY`.',
      permissionsNote:
        '`ask` and `--readonly` pass `--workspace-trust=untrusted` and ' +
        '`--trust-tools=read_file,grep_search` (not a read-only filesystem guarantee; only ' +
        '`--readonly` `send` checks post-run git deltas). `--restricted` passes `--sandbox` ' +
        '(Kiro V3 command sandbox; fails closed on startup if unavailable) without ' +
        '`--trust-all-tools`. Writable `send` respects native Kiro permissions without ' +
        '`--trust-all-tools`; grant tool permissions in Kiro for autonomous edits.',
      notes: [
        '**On-demand model discovery**: Inherit without lookup by default, and pass explicit ' +
          'full IDs verbatim. Only on request or for an ambiguous model name, run ' +
          '`kiro-cli chat --list-models --format json` using the same resolved binary shown by ' +
          '`cospan doctor --check`—never guess model IDs.',
        '**Native auth only**: Uses existing local `kiro-cli` login or `KIRO_API_KEY`; never ' +
          'copy credentials or run interactive login during delegated turns.',
      ],
    },
  },
  {
    id: 'pi',
    displayName: 'Pi Coding Agent',
    availability: 'implemented',
    support: 'best-effort',
    skill: 'shared',
    discovery: {
      envVar: 'PI_BIN',
      binName: 'pi',
      winFallbacks: (home, { getEnv }) => [
        ...piNpmPrefixBins(getEnv),
        piManagedBin(home, getEnv, { windows: true }),
      ],
      posixFallbacks: (home, { getEnv }) => [
        ...piNpmPrefixBins(getEnv, 'bin'),
        piManagedBin(home, getEnv),
        path.join(home, '.local', 'bin', 'pi'),
        '/opt/homebrew/bin/pi',
        '/usr/local/bin/pi',
      ],
      installHint: 'Install Pi from https://pi.dev/ and verify with `pi --version`.',
    },
    config: {
      efforts: {
        values: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
    },
    contracts: [
      {
        args: ['--help', '--offline', '--no-extensions', '--no-mcp'],
        requiredFlags: [
          '--mode',
          '--print',
          '--session',
          '--no-session',
          '--model',
          '--thinking',
          '--tools',
          '--no-mcp',
          '--no-extensions',
          '--offline',
        ],
      },
    ],
    resume: {
      supported: true,
      flag: '--session',
    },
    docs: {
      title: 'Pi Coding Agent (`pi`)',
      aliases: ['pi-coding-agent'],
      strengths:
        'Delegate repository review, debugging, and implementation to Pi headless sessions.',
      setupNote:
        'Install [Pi](https://pi.dev/) with its official installer or through npm ' +
        '(`@earendil-works/pi-coding-agent`). Use Pi 1.12.0 or later with the `agent_settled` ' +
        'JSON stream event and Node.js 22.19.0 or later. Verified with Pi 1.12.0. ' +
        'The managed launcher is under `$PI_CODING_AGENT_DIR/bin` or `~/.pi/agent/bin`.',
      permissionsNote:
        '`ask` and `--readonly` expose only `read,grep,find,ls`, disable extensions and MCP, ' +
        'and pass `--offline` to disable startup network operations. ' +
        'Writable `send` uses native Pi settings. Pi has no OS sandbox, so `--restricted` fails ' +
        'explicitly.',
      notes: [
        '**Native settings**: Use `pi --list-models [search]` to look up a model ID when needed. ' +
          'Cospan forwards the effort to `--thinking` and uses the existing Pi provider login.',
      ],
    },
  },
]);

function isTargetImplemented(spec) {
  return spec?.availability === 'implemented';
}

export function listActiveTargetSpecs(catalog = TARGET_CATALOG) {
  return catalog.filter(isTargetImplemented);
}

export function listActiveTargetIds(catalog = TARGET_CATALOG) {
  return listActiveTargetSpecs(catalog).map((spec) => spec.id);
}

export function getTargetSpec(targetId, catalog = TARGET_CATALOG) {
  if (!targetId) return null;
  const id = String(targetId).toLowerCase();
  return catalog.find((spec) => spec.id === id && isTargetImplemented(spec)) || null;
}

export function listSharedSkillTargetSpecs(catalog = TARGET_CATALOG) {
  return listActiveTargetSpecs(catalog).filter((spec) => spec.skill === 'shared');
}

export function listDedicatedSkillTargetIds(catalog = TARGET_CATALOG) {
  return listActiveTargetSpecs(catalog)
    .filter((spec) => spec.skill === 'dedicated')
    .map((spec) => spec.id);
}

export function formatTargetList(ids, { quote = '', conjunction = null } = {}) {
  const items = ids.map((id) => `${quote}${id}${quote}`);
  if (items.length === 0) return '';
  if (!conjunction || items.length === 1) return items.join(', ');
  if (items.length === 2) return `${items[0]} ${conjunction} ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, ${conjunction} ${items.at(-1)}`;
}
