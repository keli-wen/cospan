import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { replaceFile } from '../../runtime/jobs/state-lock.mjs';
import { listDedicatedSkillTargetIds, TARGET_CATALOG } from '../../runtime/targets/catalog.mjs';
import {
  buildSpawnCommand,
  discoverAllTargets,
  loadTargets,
  saveTargets,
} from '../../runtime/targets/registry.mjs';
import { cospanHomeDir, ensureDefaultGlobalConfig } from '../../runtime/targets/config.mjs';
import { renderCodexDrawReference } from './codex-draw-reference.mjs';
import {
  renderAgyDelegateSkill,
  renderCodexDelegateSkill,
  renderDelegateTargetReference,
  selectSharedSkillTargets,
} from './delegate-template.mjs';
import { renderAgyFlowSkill, renderCodexFlowSkill } from './flow-skill-template.mjs';
import { renderMcpTargetsMetadataModule, syncMcpTargetsMetadata } from './mcp-metadata-sync.mjs';
import {
  COSPAN_BIN_PATH,
  IS_NPM_INSTALL,
  IS_NPX_CACHE,
  PACKAGE_ROOT,
  PACKAGE_VERSION,
} from '../../runtime/targets/package-bin.mjs';
import {
  renderAgyClaudeModelsReference,
  renderAgyHostJobsSkill,
  renderAgyHostTargetSkill,
  renderAgySidecarManifest,
  renderCodexHostJobsSkill,
  renderCodexHostTargetSkill,
  renderGrokSearchReference,
} from './templates.mjs';
import { syncDshClient } from './dsh-client-sync.mjs';

export { COSPAN_BIN_PATH, PACKAGE_ROOT } from '../../runtime/targets/package-bin.mjs';

function writeCleanDirFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function writeJsonFileAtomic(filePath, payload) {
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n');
    replaceFile(tmpPath, filePath);
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
}

function writeTargetReferences(skillDir, targetId, hostMode, cospanBin, platform) {
  if (targetId === 'agy') {
    writeCleanDirFile(
      path.join(skillDir, 'references', 'claude-models.md'),
      renderAgyClaudeModelsReference()
    );
  } else if (targetId === 'codex') {
    writeCleanDirFile(
      path.join(skillDir, 'references', 'draw.md'),
      renderCodexDrawReference({ hostMode, cospanBin, platform })
    );
  } else if (targetId === 'grok') {
    writeCleanDirFile(
      path.join(skillDir, 'references', 'live-search.md'),
      renderGrokSearchReference()
    );
  }
}

function writeDelegateSkillFiles(skillDir, skillMarkdown, sharedTargets) {
  writeCleanDirFile(path.join(skillDir, 'SKILL.md'), skillMarkdown);
  for (const spec of sharedTargets) {
    writeCleanDirFile(
      path.join(skillDir, 'references', `${spec.id}.md`),
      renderDelegateTargetReference(spec)
    );
  }
}

/**
 * Install the Antigravity (`agy`) plugin bundle into `~/.gemini/config/plugins/cospan/`.
 */
export function installForAgyHost({
  discovered,
  force = false,
  cospanBin = COSPAN_BIN_PATH,
  platform = process.platform,
  catalog = TARGET_CATALOG,
  pluginsRoot = process.env.COSPAN_AGY_PLUGINS_DIR ||
    path.join(os.homedir(), '.gemini', 'config', 'plugins'),
}) {
  const pluginDir = path.join(pluginsRoot, 'cospan');
  const skillsRoot = path.join(pluginDir, 'skills');
  fs.rmSync(skillsRoot, { recursive: true, force: true });
  fs.mkdirSync(skillsRoot, { recursive: true });

  const mountedTargets = [];
  for (const targetId of listDedicatedSkillTargetIds(catalog)) {
    if (force || discovered[targetId]?.installed) {
      mountedTargets.push(targetId);
      const skillDir = path.join(skillsRoot, `cospan-${targetId}`);
      writeCleanDirFile(
        path.join(skillDir, 'SKILL.md'),
        renderAgyHostTargetSkill({ targetId, cospanBin, platform, catalog })
      );
      writeTargetReferences(skillDir, targetId, 'agy', cospanBin, platform);
    }
  }

  const sharedTargets = selectSharedSkillTargets({ discovered, force, catalog });
  const hasDelegate = sharedTargets.length > 0;
  if (hasDelegate) {
    writeDelegateSkillFiles(
      path.join(skillsRoot, 'cospan-delegate'),
      renderAgyDelegateSkill({ targets: sharedTargets, cospanBin, platform }),
      sharedTargets
    );
  }

  writeCleanDirFile(
    path.join(skillsRoot, 'cospan-flow', 'SKILL.md'),
    renderAgyFlowSkill({ cospanBin, platform })
  );
  writeCleanDirFile(
    path.join(skillsRoot, 'cospan-jobs', 'SKILL.md'),
    renderAgyHostJobsSkill({ cospanBin, platform })
  );

  const sidecarDir = path.join(pluginDir, 'sidecars', 'cospan_board');
  fs.mkdirSync(sidecarDir, { recursive: true });
  const sidecarPath = path.join(sidecarDir, 'sidecar.json');
  writeJsonFileAtomic(sidecarPath, renderAgySidecarManifest());

  const srcIconSvg = path.join(PACKAGE_ROOT, 'assets', 'icon.svg');
  const hasIconSvg = fs.existsSync(srcIconSvg);
  if (hasIconSvg) {
    fs.mkdirSync(path.join(pluginDir, 'assets'), { recursive: true });
    fs.copyFileSync(srcIconSvg, path.join(pluginDir, 'assets', 'icon.svg'));
  }

  const manifest = {
    name: 'cospan',
    displayName: 'Cospan',
    version: PACKAGE_VERSION,
    description:
      'Unified orchestration across coding agents — connect Antigravity (agy), OpenAI Codex, ' +
      'Claude Code, DeepSeek Harness (dsh), and Grok Build (grok) via async delegation and ' +
      'programmable cross-harness workflows (cospan-flow).',
    ...(hasIconSvg ? { logo: 'assets/icon.svg' } : {}),
    author: 'Keli Wen',
    repository: 'https://github.com/keli-wen/cospan',
    suggestedPrompts: [
      'Use cospan-codex in --readonly mode to review our current git diff',
      'Use cospan-agy with --model hydrogen --effort xhigh to review this design',
      'Use cospan-flow to list or run saved cross-harness workflows in this workspace',
    ],
  };
  writeJsonFileAtomic(path.join(pluginDir, 'plugin.json'), manifest);
  const mountedSkills = [
    ...mountedTargets.map((t) => `cospan-${t}`),
    ...(hasDelegate ? ['cospan-delegate'] : []),
  ];
  writeCleanDirFile(
    path.join(pluginDir, 'README.md'),
    `# Cospan (Antigravity Host Bundle)\n\nGenerated by \`cospan install\`. Provides:\n` +
      mountedSkills.map((s) => `- \`${s}\`\n`).join('') +
      `- \`cospan-flow\`\n- \`cospan-jobs\` (internal)\n`
  );

  return {
    host: 'agy',
    pluginDir,
    sidecar: sidecarPath,
    skills: [...mountedSkills, 'cospan-flow', 'cospan-jobs'],
  };
}

function copyPluginAssets(destRoot) {
  const srcAssetsDir = path.join(PACKAGE_ROOT, 'assets');
  const destAssetsDir = path.join(destRoot, 'assets');
  const copied = { svg: false, png128: false };
  for (const [key, filename] of [
    ['svg', 'icon.svg'],
    ['png128', 'icon-128.png'],
  ]) {
    const src = path.resolve(srcAssetsDir, filename);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(destAssetsDir, { recursive: true });
    const dst = path.resolve(destAssetsDir, filename);
    if (src !== dst) fs.copyFileSync(src, dst);
    copied[key] = true;
  }
  return copied;
}

function isGeneratedCodexSkillDir(skillsRoot, dirName) {
  const skillDir = path.join(skillsRoot, dirName);
  const stat = fs.lstatSync(skillDir, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return false;
  const skillFile = path.join(skillDir, 'SKILL.md');
  const fileStat = fs.lstatSync(skillFile, { throwIfNoEntry: false });
  if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile()) return false;
  const head = fs.readFileSync(skillFile, 'utf8').slice(0, 1024);
  if (dirName === 'jobs') return head.includes('\n# cospan:jobs (');
  if (dirName === 'flow') return head.includes('\n# $cospan:flow — ');
  if (dirName === 'delegate') return head.includes('\n# $cospan:delegate — ');
  return head.includes(`\n# $cospan:${dirName} — Delegate to `);
}

function cleanManagedCodexSkills(skillsRoot, { mountedTargets, catalog, hasDelegate }) {
  if (fs.lstatSync(skillsRoot, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Refusing to sync into symlinked skills directory: ${skillsRoot}`);
  }
  const activeDirs = new Set([...mountedTargets, 'flow', 'jobs']);
  const delegateDir = path.join(skillsRoot, 'delegate');
  const delegateStat = fs.lstatSync(delegateDir, { throwIfNoEntry: false });
  if (delegateStat) {
    if (delegateStat.isSymbolicLink() && hasDelegate) {
      throw new Error(`Refusing to sync into symlinked skill directory: ${delegateDir}`);
    }
    if (isGeneratedCodexSkillDir(skillsRoot, 'delegate')) {
      activeDirs.add('delegate');
    } else if (hasDelegate) {
      throw new Error(`Refusing to overwrite non-cospan delegate skill directory: ${delegateDir}`);
    }
  }
  for (const spec of catalog) {
    if (!activeDirs.has(spec.id) && isGeneratedCodexSkillDir(skillsRoot, spec.id)) {
      activeDirs.add(spec.id);
    }
  }
  for (const skillId of activeDirs) {
    const skillDir = path.join(skillsRoot, skillId);
    if (fs.lstatSync(skillDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Refusing to sync into symlinked skill directory: ${skillDir}`);
    }
    fs.rmSync(skillDir, { recursive: true, force: true });
  }
}

function writeCodexBundleAtRoot({
  bundleRoot,
  discovered,
  force,
  cospanBin,
  cleanSkillsRoot = true,
  mcpCommand = 'node',
  mcpArgs = ['src/mcp/cospan-mcp.mjs'],
  catalog = TARGET_CATALOG,
}) {
  const dedicatedTargetIds = listDedicatedSkillTargetIds(catalog);
  const mountedTargets = dedicatedTargetIds.filter((id) => force || discovered[id]?.installed);
  const sharedTargets = selectSharedSkillTargets({ discovered, force, catalog });
  const hasDelegate = sharedTargets.length > 0;

  const skillsRoot = path.join(bundleRoot, 'skills');
  if (cleanSkillsRoot) {
    fs.rmSync(skillsRoot, { recursive: true, force: true });
  } else {
    cleanManagedCodexSkills(skillsRoot, { mountedTargets, catalog, hasDelegate });
  }
  fs.mkdirSync(skillsRoot, { recursive: true });

  for (const targetId of mountedTargets) {
    const skillDir = path.join(skillsRoot, targetId);
    writeCleanDirFile(
      path.join(skillDir, 'SKILL.md'),
      renderCodexHostTargetSkill({ targetId, cospanBin, catalog })
    );
    writeTargetReferences(skillDir, targetId, 'mcp', cospanBin);
  }

  if (hasDelegate) {
    writeDelegateSkillFiles(
      path.join(skillsRoot, 'delegate'),
      renderCodexDelegateSkill({ targets: sharedTargets, cospanBin }),
      sharedTargets
    );
  }

  writeCleanDirFile(path.join(skillsRoot, 'flow', 'SKILL.md'), renderCodexFlowSkill({ cospanBin }));
  writeCleanDirFile(path.join(skillsRoot, 'jobs', 'SKILL.md'), renderCodexHostJobsSkill());

  const assets = copyPluginAssets(bundleRoot);
  const advertisedSkills = [
    ...dedicatedTargetIds.map((id) => `$cospan:${id}`),
    ...(hasDelegate ? ['$cospan:delegate'] : []),
    '$cospan:flow',
  ].join(', ');

  const codexManifest = {
    name: 'cospan',
    version: PACKAGE_VERSION,
    description:
      'Persona-free cross-harness delegation & programmable workflows for Codex ' +
      `(${advertisedSkills} + cospan MCP).`,
    keywords: (
      'cospan cospan-flow workflows orchestration multi-agent coding-agent subagents code-review ' +
      'mcp agent-skills agy antigravity codex claude-code deepseek-harness dsh grok ' +
      'multi-harness delegation'
    ).split(' '),
    skills: './skills/',
    mcpServers: './.mcp.json',
    interface: {
      displayName: 'Cospan',
      shortDescription:
        'Delegate tasks or run programmable cross-harness workflows across ' +
        'Antigravity, Codex, Claude Code, DeepSeek Harness, and Grok Build.',
      developerName: 'Keli Wen',
      category: 'Developer Tools',
      capabilities: ['Skills', 'MCP'],
      ...(assets.svg ? { composerIcon: './assets/icon.svg' } : {}),
      ...(assets.png128 ? { logo: './assets/icon-128.png' } : {}),
      defaultPrompt: [
        'Use $cospan:agy in readonly mode to analyze this module',
        'Use $cospan:codex with explicit model/effort for a detached review',
        'Use $cospan:flow to list or run saved cross-harness workflows',
      ],
    },
  };
  writeCleanDirFile(
    path.join(bundleRoot, '.codex-plugin', 'plugin.json'),
    JSON.stringify(codexManifest, null, 2) + '\n'
  );

  const mcpJson = {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: {
      cospan: {
        type: 'stdio',
        command: mcpCommand,
        cwd: './',
        ...(mcpArgs.length ? { args: mcpArgs } : {}),
      },
    },
  };
  writeCleanDirFile(path.join(bundleRoot, '.mcp.json'), JSON.stringify(mcpJson, null, 2) + '\n');
  return { mountedTargets, hasDelegate };
}

function formatCodexSkillList({ mountedTargets, hasDelegate }) {
  return [
    ...mountedTargets.map((t) => `$cospan:${t}`),
    ...(hasDelegate ? ['$cospan:delegate'] : []),
    '$cospan:flow',
    'cospan:jobs',
  ];
}

/** Regenerate the checked-in Codex bundle and MCP metadata without discovering host CLIs. */
export function syncRepositoryBundle({
  packageRoot = PACKAGE_ROOT,
  catalog = TARGET_CATALOG,
} = {}) {
  syncMcpTargetsMetadata({ packageRoot, catalog });
  const mounted = writeCodexBundleAtRoot({
    bundleRoot: packageRoot,
    discovered: {},
    force: true,
    cospanBin: '<skill-dir>/../../bin/cospan.mjs',
    cleanSkillsRoot: false,
    catalog,
  });
  return {
    packageRoot,
    skills: formatCodexSkillList(mounted),
  };
}

function copyMarketplaceMcpFiles({
  packageRoot,
  marketPluginRoot,
  cospanBin,
  useLauncher,
  catalog = TARGET_CATALOG,
}) {
  const pkgMcpDir = path.join(packageRoot, 'src', 'mcp');
  const fallbackMcpDir = path.join(PACKAGE_ROOT, 'src', 'mcp');
  const names = new Set([
    ...(fs.existsSync(fallbackMcpDir)
      ? fs.readdirSync(fallbackMcpDir).filter((f) => f.endsWith('.mjs'))
      : []),
    ...(fs.existsSync(pkgMcpDir)
      ? fs.readdirSync(pkgMcpDir).filter((f) => f.endsWith('.mjs'))
      : []),
  ]);
  for (const name of names) {
    if (name === 'targets-metadata.mjs') continue;
    const primary = path.join(pkgMcpDir, name);
    const srcPath = fs.existsSync(primary) ? primary : path.join(fallbackMcpDir, name);
    writeCleanDirFile(path.join(marketPluginRoot, 'mcp', name), fs.readFileSync(srcPath, 'utf8'));
  }
  writeCleanDirFile(
    path.join(marketPluginRoot, 'mcp', 'targets-metadata.mjs'),
    renderMcpTargetsMetadataModule(catalog)
  );
  writeCleanDirFile(
    path.join(marketPluginRoot, 'mcp', 'cospan-runtime.json'),
    JSON.stringify({ cospanBin }, null, 2) + '\n'
  );
  if (useLauncher) {
    const launcherPath = path.join(marketPluginRoot, 'mcp', 'run-mcp.sh');
    writeCleanDirFile(
      launcherPath,
      `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/cospan-mcp.mjs"\n`
    );
    fs.chmodSync(launcherPath, 0o755);
  }
}

function runCodexPluginCmd(codexBin, subArgs, timeout) {
  const spawnCmd = buildSpawnCommand(codexBin, subArgs);
  return spawnSync(spawnCmd.cmd, spawnCmd.args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    windowsVerbatimArguments: Boolean(spawnCmd.windowsVerbatimArguments),
  });
}

function registerCodexLocalMarketplace(codexBin, marketplaceRoot) {
  const registration = { attempted: true, ok: false, details: [] };
  runCodexPluginCmd(
    codexBin,
    ['--enable', 'plugins', 'plugin', 'remove', 'cospan@cospan-local'],
    10000
  );
  runCodexPluginCmd(
    codexBin,
    ['--enable', 'plugins', 'plugin', 'marketplace', 'remove', 'cospan-local'],
    10000
  );
  const mAdd = runCodexPluginCmd(
    codexBin,
    ['--enable', 'plugins', 'plugin', 'marketplace', 'add', marketplaceRoot],
    15000
  );
  registration.details.push({
    step: 'marketplace_add',
    status: mAdd.status,
    stdout: (mAdd.stdout || '').trim(),
    stderr: (mAdd.stderr || '').trim(),
  });
  const pAdd = runCodexPluginCmd(
    codexBin,
    ['--enable', 'plugins', 'plugin', 'add', 'cospan@cospan-local'],
    15000
  );
  registration.details.push({
    step: 'plugin_add',
    status: pAdd.status,
    stdout: (pAdd.stdout || '').trim(),
    stderr: (pAdd.stderr || '').trim(),
  });
  registration.ok = mAdd.status === 0 && pAdd.status === 0;
  return registration;
}

// Only a source checkout owns mutable generated files. Git worktrees have a .git file.
const sourceCheckout = !IS_NPM_INSTALL && fs.existsSync(path.join(PACKAGE_ROOT, '.git'));

export function installForCodexHost({
  discovered,
  force = false,
  cospanBin = COSPAN_BIN_PATH,
  registerWithCodexCli = true,
  packageRoot = PACKAGE_ROOT,
  catalog = TARGET_CATALOG,
  marketplaceRoot = process.env.COSPAN_CODEX_MARKETPLACE_DIR ||
    path.join(cospanHomeDir(), 'codex-marketplace'),
}) {
  if (sourceCheckout || packageRoot !== PACKAGE_ROOT) {
    writeCodexBundleAtRoot({
      bundleRoot: packageRoot,
      discovered,
      force,
      cospanBin: '<skill-dir>/../../bin/cospan.mjs',
      catalog,
    });
  }

  const marketPluginRoot = path.join(marketplaceRoot, 'plugins', 'cospan');
  fs.rmSync(marketPluginRoot, { recursive: true, force: true });
  fs.mkdirSync(marketPluginRoot, { recursive: true });
  const useLauncher = process.platform !== 'win32';
  const mounted = writeCodexBundleAtRoot({
    bundleRoot: marketPluginRoot,
    discovered,
    force,
    cospanBin,
    mcpCommand: useLauncher ? './mcp/run-mcp.sh' : 'node',
    mcpArgs: useLauncher ? [] : ['mcp/cospan-mcp.mjs'],
    catalog,
  });
  copyMarketplaceMcpFiles({ packageRoot, marketPluginRoot, cospanBin, useLauncher, catalog });

  const marketplaceManifest = {
    name: 'cospan-local',
    plugins: [{ name: 'cospan', source: { source: 'local', path: './plugins/cospan' } }],
  };
  writeCleanDirFile(
    path.join(marketplaceRoot, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify(marketplaceManifest, null, 2) + '\n'
  );

  const codexBin = discovered.codex?.binary;
  const registration =
    registerWithCodexCli && codexBin
      ? registerCodexLocalMarketplace(codexBin, marketplaceRoot)
      : { attempted: false, ok: false, details: [] };

  return {
    host: 'codex',
    packageRoot,
    marketplaceRoot,
    skills: formatCodexSkillList(mounted),
    registration,
  };
}

function rememberTargets(discovered) {
  const targets = loadTargets();
  if (!targets) return null;
  for (const [id, info] of Object.entries(discovered)) {
    const previous = targets[id];
    if (previous?.pinned === true) {
      if (info.binary === previous.binary && info.version) {
        targets[id] = { ...previous, version: info.version };
      }
      continue;
    }
    if (!info.installed) {
      // An invalid override says nothing about the CLI remembered for GUI hosts.
      if (info.selection === 'env' && previous?.binary && fs.existsSync(previous.binary)) continue;
      delete targets[id];
      continue;
    }
    const version = info.version ?? (info.binary === previous?.binary ? previous.version : null);
    targets[id] = { binary: info.binary, version };
  }
  return saveTargets(targets);
}

export function runInstall({ host = 'all', force = false, registerWithCodexCli = true } = {}) {
  if (IS_NPX_CACHE) {
    throw new Error(
      'Cannot install persistent plugins from the temporary npx cache. ' +
        'Run npm install -g cospan@latest, then cospan install --host ' +
        host
    );
  }
  if (sourceCheckout) syncDshClient();
  const configFile = ensureDefaultGlobalConfig();
  const discovered = discoverAllTargets();
  const targetsPath = rememberTargets(discovered);

  const results = [];
  if (host === 'all' || host === 'agy') {
    results.push(installForAgyHost({ discovered, force }));
  }
  if (host === 'all' || host === 'codex') {
    results.push(installForCodexHost({ discovered, force, registerWithCodexCli }));
  }
  return { configFile, targetsPath, discovered, results };
}
