import { cliCommandPrefix } from '../../runtime/targets/package-bin.mjs';
import { DEFAULT_SEND_TIMEOUT, MAX_BACKGROUND_TIMEOUT } from '../../runtime/jobs/contract.mjs';
import { listSharedSkillTargetSpecs, TARGET_CATALOG } from '../../runtime/targets/catalog.mjs';
import { renderAgyWaitRecipeSection } from './templates.mjs';

export function selectSharedSkillTargets({
  discovered = {},
  force = false,
  catalog = TARGET_CATALOG,
} = {}) {
  return listSharedSkillTargetSpecs(catalog).filter(
    (spec) => force || Boolean(discovered[spec.id]?.installed)
  );
}

function targetDiscoveryLabel(spec) {
  const base = spec.docs?.title || `${spec.displayName} (\`${spec.id}\`)`;
  const aliases = Array.isArray(spec.docs?.aliases) ? spec.docs.aliases.filter(Boolean) : [];
  if (!aliases.length) return base;
  return `${base} [${aliases.join(', ')}]`;
}

function formatSupportLabel(support) {
  return support === 'core' ? 'core' : 'best-effort';
}

function renderTargetIndexTable(targets, refPrefix) {
  const rows = targets.map((spec) => {
    const title = spec.docs?.title || spec.displayName;
    const refPath = `${refPrefix}references/${spec.id}.md`;
    return `| ${title} | \`${spec.id}\` | ${formatSupportLabel(spec.support)} | \`${refPath}\` |`;
  });
  return ['| Target | ID | Support | Details |', '| --- | --- | --- | --- |', ...rows].join('\n');
}

function formatYamlString(value) {
  return JSON.stringify(String(value).replace(/\r?\n/gu, ' '));
}

function renderDelegateDescription(targets, { prefix = '' } = {}) {
  const targetNames = targets.map(targetDiscoveryLabel).join(', ');
  const tag = prefix ? ` (${prefix})` : '';
  return formatYamlString(
    `Point-to-point headless delegation via cospan${tag} to additional CLI harnesses ` +
      `without a dedicated skill: ${targetNames}. Open this skill and read ` +
      `references/<id>.md only for the selected target.`
  );
}

export function renderAgyDelegateSkill({ targets, cospanBin, platform = process.platform }) {
  if (!Array.isArray(targets) || targets.length === 0) return null;
  const cmd = cliCommandPrefix(cospanBin);
  const useInlineWait = platform === 'win32';
  const waitFlag = useInlineWait ? ' --wait' : '';
  const desc = renderDelegateDescription(targets);
  const launchTitle = useInlineWait
    ? 'Managed delegation (`send --wait`, default for any real task or tool-using work)'
    : 'Background session (`send`, default for any real task or tool-using work)';
  const continueNote = useInlineWait
    ? `(Run with \`WaitMsBeforeAsync: 500\` and end your turn; send only the delta instruction ` +
      `rather than restating the whole prior prompt.)\n`
    : `(Send only the delta instruction rather than restating the whole prior prompt; ` +
      `collect the new linked job ID with \`wait\`, or pass \`--wait\` to wait in one call.)\n`;
  return (
    `---\nname: cospan-delegate\ndescription: ${desc}\n---\n\n` +
    `# cospan-delegate — Delegate to Additional CLI Harnesses\n\n` +
    `Prefer a target's dedicated \`cospan-<id>\` skill when available. Use ` +
    `\`cospan-delegate\` for the additional harnesses listed below.\n\n` +
    `## 0. Target Index (Load Only the Selected Reference)\n\n` +
    `${renderTargetIndexTable(targets, '')}\n\n` +
    `- Read **only** \`references/<id>.md\` (in this skill's directory) for the target you are ` +
    `dispatching before running \`send\` or \`ask\`—do not load unrelated target references.\n\n` +
    `## 1. Launch (\`send${waitFlag}\` vs \`ask\`)\n\n` +
    `- **${launchTitle}:**\n` +
    `  \`\`\`bash\n` +
    `  ${cmd} send --to <id>${waitFlag} [--readonly] [--restricted] [--raw] \\\n` +
    `    [--model <model>] [--effort <level>] [--timeout ${DEFAULT_SEND_TIMEOUT}] ` +
    `--prompt "<task>"\n` +
    `  \`\`\`\n` +
    `  - Check \`references/<id>.md\` for target-specific setup, model/effort flags, ` +
    `permission limits, and resume support.\n` +
    `  - **Timeout**: defaults to \`${DEFAULT_SEND_TIMEOUT}\` ` +
    `(max \`${MAX_BACKGROUND_TIMEOUT}\` per turn); resume via \`continue\` when supported.\n\n` +
    `- **Fast read-only foreground check (\`ask\`):**\n` +
    `  \`\`\`bash\n` +
    `  ${cmd} ask --to <id> --prompt "<short question>"\n` +
    `  \`\`\`\n\n` +
    renderAgyWaitRecipeSection(cmd, useInlineWait) +
    `## 3. Continuation, Observation & Result Discipline\n\n` +
    `- **Follow up (when supported by \`references/<id>.md\`):**\n` +
    `  \`\`\`bash\n` +
    `  ${cmd} continue --id <job-id>${waitFlag} --prompt "<delta follow-up instructions>"\n` +
    `  \`\`\`\n` +
    `  ${continueNote}` +
    `- **Bounded progress peek (<= 8 KiB JSON):** \`${cmd} observe <job-id>\`\n` +
    `- **Cancel a running job:** \`${cmd} cancel <job-id>\`\n` +
    `- **Result discipline**: Preserve \`file:line\` citations, observed facts vs hypotheses, ` +
    `and explicit delegation errors without silently substituting host-side answers.\n`
  );
}

export function renderCodexDelegateSkill({ targets, cospanBin }) {
  if (!Array.isArray(targets) || targets.length === 0) return null;
  const cmd = cliCommandPrefix(cospanBin);
  const desc = renderDelegateDescription(targets, { prefix: '$cospan:delegate' });
  return (
    `---\nname: delegate\ndescription: ${desc}\n---\n\n` +
    `# $cospan:delegate — Delegate to Additional CLI Harnesses\n\n` +
    `Prefer a target's dedicated \`$cospan:<id>\` skill when available. Use ` +
    `\`$cospan:delegate\` for the additional harnesses listed below.\n\n` +
    `## 0. Target Index (Load Only the Selected Reference)\n\n` +
    `${renderTargetIndexTable(targets, '<skill-dir>/')}\n\n` +
    `- Read **only** \`<skill-dir>/references/<id>.md\` (\`references/<id>.md\` in this ` +
    `skill's directory) for the target you are dispatching—do not load unrelated references.\n\n` +
    `## 1. Preferred Path: Bundled \`cospan\` MCP Tools\n\n` +
    `1. **Dispatch (\`cospan_send\`):** pass \`cwd\`, \`to: "<id>"\`, \`prompt\`, and ` +
    `optional \`readonly\`, \`restricted\`, \`model\`, \`effort\`, \`raw\`, \`timeout\` ` +
    `(default \`"${DEFAULT_SEND_TIMEOUT}"\`, max \`"${MAX_BACKGROUND_TIMEOUT}"\` per turn; ` +
    `use \`cospan_continue\` for longer runs when supported).\n` +
    `2. **Collect (\`cospan_wait\`):** pass \`{ "cwd": "<workspace>", "id": "<job_id>", ` +
    `"timeout": "20m" }\` (or \`ids: [...]\` for batch WaitAll). Re-call on \`exit_code === 2\` ` +
    `(\`running\`); on \`exit_code === 5\` (\`attention\`, e.g. timeout or permission denial), ` +
    `check with the user before continuing—never retry automatically or broaden permissions ` +
    `without user approval.\n` +
    `3. **Follow-up / Peek / Fast Q&A:** \`cospan_continue\` (when supported by ` +
    `\`references/<id>.md\`), \`cospan_observe\`, \`cospan_ask\`, \`cospan_cancel\`.\n` +
    `4. **Result Discipline:** Preserve \`file:line\` citations, observed facts vs inferences, ` +
    `and explicit delegation failures verbatim.\n\n` +
    `## 2. CLI Fallback (only if \`cospan\` MCP server is unavailable)\n\n` +
    `Run unsandboxed in your workspace directory:\n` +
    `\`\`\`bash\n${cmd} send --to <id> [--readonly] --prompt "<task>"\n` +
    `${cmd} wait <job-id...> --timeout 10m\n\`\`\`\n`
  );
}

function formatModelAndEffortLines(spec) {
  const shortcuts = spec.config?.modelShortcuts || [];
  const efforts = spec.config?.efforts;
  const modelLine = shortcuts.length
    ? `- **Models**: pass shortcuts verbatim (${shortcuts.map((s) => `\`${s}\``).join(', ')}), ` +
      `or pass an explicit full model ID verbatim; omit \`model\` / \`--model\` to use ` +
      `${spec.docs?.defaultNote || 'native CLI defaults (`inherit`)'}. Never guess version ` +
      `numbers or append effort suffixes.`
    : `- **Models**: defaults to native CLI settings (\`inherit\`); pass an explicit ` +
      `\`model\` / \`--model\` verbatim when overriding.`;
  const effortLine = efforts?.values?.length
    ? `- **Reasoning effort**: pass separately via \`effort\` / \`--effort\`: ` +
      `${efforts.values.map((v) => `\`${v}\``).join(', ')}` +
      `${efforts.qualifier ? ` (${efforts.qualifier})` : ''}.`
    : `- **Reasoning effort**: \`--effort\` is not supported (uses native CLI defaults); ` +
      `omit \`effort\`.`;
  return `${modelLine}\n${effortLine}`;
}

function formatSetupLine(spec) {
  const bits = [
    spec.discovery?.binName ? `binary \`${spec.discovery.binName}\`` : '',
    spec.discovery?.envVar ? `override \`${spec.discovery.envVar}\`` : '',
  ].filter(Boolean);
  const lead = bits.length ? `${bits.join(', ')}. ` : '';
  const body = spec.docs?.setupNote || spec.discovery?.installHint || '';
  return `- **Setup & binary**: ${lead}${body}`;
}

function formatResumeLine(resume) {
  if (resume?.supported) {
    const flagNote = resume.flag ? ` (native \`${resume.flag}\`)` : '';
    const detail = resume.notes || `Supported via \`continue\`${flagNote}.`;
    return `- **Session resume**: ${detail}`;
  }
  const detail =
    resume?.notes ||
    'Session continuation (`continue`) is not supported for this target; ' +
      'start a fresh turn or use `restart`.';
  return `- **Session resume**: ${detail}`;
}

export function renderDelegateTargetReference(spec) {
  const title = spec.docs?.title || `${spec.displayName} (\`${spec.id}\`)`;
  const supportNote =
    spec.support === 'core'
      ? 'Core harness with proactive compatibility checks.'
      : 'Maintainer-supported on a best-effort basis. Report regressions via GitHub issues ' +
        'with the CLI version, OS, host, resolved binary source (`cospan doctor --check`), ' +
        'and a minimal redacted reproduction.';
  const permissionsNote =
    spec.docs?.permissionsNote ||
    'Verify target-specific `--readonly` and `--restricted` support in this adapter before ' +
      'relying on write or sandbox enforcement; unsupported protections fail explicitly rather ' +
      'than relaxing silently.';
  const extraNotes = Array.isArray(spec.docs?.notes) ? spec.docs.notes.filter(Boolean) : [];

  const summary = spec.docs?.strengths || `Headless delegation adapter for ${spec.displayName}.`;
  return (
    `# ${title}\n\n` +
    `${summary}\n\n` +
    `Use the dispatch, wait, and result workflow in \`SKILL.md\` with target ID ` +
    `\`${spec.id}\`.\n\n` +
    `- **Support**: ${supportNote}\n` +
    `${formatSetupLine(spec)}\n` +
    `${formatModelAndEffortLines(spec)}\n` +
    `- **Permissions & sandbox**: ${permissionsNote}\n` +
    `${formatResumeLine(spec.resume)}\n` +
    extraNotes.map((note) => `- ${note}\n`).join('')
  );
}
