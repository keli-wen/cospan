import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildDshClientBundle } from '../../src/hosts/install/dsh-client-sync.mjs';
import {
  installForAgyHost,
  installForCodexHost,
  syncRepositoryBundle,
} from '../../src/hosts/install/installer.mjs';
import { renderMcpTargetsMetadataModule } from '../../src/hosts/install/mcp-metadata-sync.mjs';
import {
  MOUNTABLE_TARGET_IDS,
  renderAgyHostTargetSkill,
  renderCodexHostTargetSkill,
} from '../../src/hosts/install/templates.mjs';
import { callTool, TOOLS } from '../../src/mcp/tools.mjs';
import { HARNESSES } from '../../src/runtime/harnesses/index.mjs';
import { DEFAULT_SEND_TIMEOUT, MAX_BACKGROUND_TIMEOUT } from '../../src/runtime/jobs/contract.mjs';
import { listActiveTargetIds, TARGET_CATALOG } from '../../src/runtime/targets/catalog.mjs';
import { COSPAN_BIN, FAKE_BIN_ENV, FAKE_FILES, ROOT_DIR } from '../helpers/paths.mjs';
import { buildChildEnv, rmTree, writeNpmCmdShim } from '../helpers/windows.mjs';

function snapshotFiles(dir, root = dir, snapshot = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      snapshotFiles(file, root, snapshot);
    } else {
      snapshot[path.relative(root, file)] = fs.readFileSync(file);
    }
  }
  return snapshot;
}

function assertCodexManifests(packageRoot) {
  const readJson = (file) => JSON.parse(fs.readFileSync(path.join(packageRoot, file), 'utf8'));
  const plugin = readJson('.codex-plugin/plugin.json');
  assert.equal(plugin.name, 'cospan');
  assert.equal(plugin.skills, './skills/');
  assert.equal(plugin.mcpServers, './.mcp.json');
  assert.deepEqual(readJson('.mcp.json').mcpServers.cospan, {
    type: 'stdio',
    command: 'node',
    cwd: './',
    args: ['src/mcp/cospan-mcp.mjs'],
  });
}

test('syncRepositoryBundle generates all skills and manifests deterministically', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-sync-bundle-'));
  t.after(() => rmTree(temp));
  const sourcePkg = path.join(temp, 'source');
  const packageRoot = path.join(temp, 'pkg');
  for (const file of ['assets', 'package.json', 'src']) {
    fs.cpSync(path.join(ROOT_DIR, file), path.join(sourcePkg, file), { recursive: true });
  }
  const installerUrl = pathToFileURL(path.join(sourcePkg, 'src/hosts/install/installer.mjs'));
  const { syncRepositoryBundle } = await import(installerUrl.href);

  const result = syncRepositoryBundle({ packageRoot });
  assert.deepEqual(result.skills, [
    ...MOUNTABLE_TARGET_IDS.map((id) => `$cospan:${id}`),
    '$cospan:delegate',
    '$cospan:flow',
    'cospan:jobs',
  ]);
  for (const id of [...MOUNTABLE_TARGET_IDS, 'delegate', 'flow', 'jobs']) {
    const skill = fs.readFileSync(path.join(packageRoot, 'skills', id, 'SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: /, id);
  }
  assert.equal(fs.existsSync(path.join(packageRoot, 'skills/kiro')), false);
  assert.ok(fs.existsSync(path.join(packageRoot, 'skills/delegate/references/kiro.md')));
  assertCodexManifests(packageRoot);

  const first = snapshotFiles(packageRoot);
  syncRepositoryBundle({ packageRoot });
  assert.deepEqual(snapshotFiles(packageRoot), first);
  for (const file of ['skills', '.codex-plugin', '.mcp.json']) {
    assert.equal(fs.existsSync(path.join(sourcePkg, file)), false, file);
  }

  await t.test('rejects a linked skills directory before changing its target', () => {
    const targetPkg = path.join(temp, 'linked-pkg');
    const skillsRoot = path.join(targetPkg, 'skills');
    const linkedSkills = path.join(temp, 'linked-skills');
    const keep = path.join(linkedSkills, 'codex', 'keep.md');
    fs.mkdirSync(path.dirname(keep), { recursive: true });
    fs.writeFileSync(keep, 'keep\n');
    fs.mkdirSync(targetPkg);
    fs.symlinkSync(linkedSkills, skillsRoot, process.platform === 'win32' ? 'junction' : 'dir');

    const before = snapshotFiles(linkedSkills);
    assert.throws(() => syncRepositoryBundle({ packageRoot: targetPkg }), {
      message: `Refusing to sync into symlinked skills directory: ${skillsRoot}`,
    });
    assert.deepEqual(snapshotFiles(linkedSkills), before);
  });
});

test('sync-bundles redirects generated files and leaves the host untouched', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-sync-script-'));
  t.after(() => rmTree(temp));
  const fakeHome = path.join(temp, 'home');
  const fakeBin = path.join(temp, 'bin');
  const codexLog = path.join(temp, 'codex-calls.log');
  const sourcePkg = path.join(temp, 'source');
  const targetPkg = path.join(temp, 'target');
  const argvPkg = path.join(temp, 'argv-target');
  const script = 'scripts/sync-bundles.mjs';
  fs.mkdirSync(fakeHome);
  fs.mkdirSync(fakeBin);

  // Keep even a regression that writes to the default package root inside the fixture.
  for (const file of ['assets', 'package.json', script, 'src', 'web', 'dsh/client-bridge.js']) {
    fs.cpSync(path.join(ROOT_DIR, file), path.join(sourcePkg, file), { recursive: true });
  }
  fs.writeFileSync(path.join(sourcePkg, '.git'), 'gitdir: fake\n');

  const privateDraft = path.join(targetPkg, 'skills/private-draft/SKILL.md');
  const draftContent = Buffer.from('# Private draft\r\n');
  fs.mkdirSync(path.dirname(privateDraft), { recursive: true });
  fs.writeFileSync(privateDraft, draftContent);
  const staleFiles = ['codex/references/stale.md', 'flow/stale.md', 'jobs/stale.md'].map((file) =>
    path.join(targetPkg, 'skills', file)
  );
  for (const file of staleFiles) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'stale\n');
  }

  fs.writeFileSync(
    path.join(fakeBin, 'fake-codex.mjs'),
    `import fs from 'node:fs';\n` +
      `const call = JSON.stringify(process.argv.slice(2));\n` +
      `fs.appendFileSync(${JSON.stringify(codexLog)}, call + '\\n');\n`
  );
  const isWindows = process.platform === 'win32';
  const codexBin = isWindows
    ? writeNpmCmdShim(fakeBin, 'codex', 'fake-codex.mjs')
    : path.join(fakeBin, 'codex');
  if (!isWindows) {
    fs.writeFileSync(codexBin, '#!/bin/sh\nexec node "${0%/*}/fake-codex.mjs" "$@"\n', {
      mode: 0o755,
    });
  }

  const runSync = (syncRoot) => {
    const env = buildChildEnv({
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      COSPAN_HOME: path.join(fakeHome, '.cospan'),
      COSPAN_CONFIG_DIR: path.join(fakeHome, '.cospan'),
      COSPAN_AGY_PLUGINS_DIR: path.join(fakeHome, '.gemini', 'config', 'plugins'),
      COSPAN_CODEX_MARKETPLACE_DIR: path.join(fakeHome, '.cospan', 'codex-marketplace'),
      CODEX_HOME: path.join(fakeHome, '.codex'),
      APPDATA: path.join(fakeHome, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(fakeHome, 'AppData', 'Local'),
      XDG_CONFIG_HOME: path.join(fakeHome, '.config'),
      PATH: [fakeBin, path.dirname(process.execPath)].join(path.delimiter),
      ...FAKE_BIN_ENV,
      CODEX_BIN: codexBin,
      COSPAN_SYNC_ROOT: syncRoot,
    });
    const run = spawnSync(process.execPath, [script, argvPkg], {
      cwd: sourcePkg,
      env,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.existsSync(codexLog), false, 'unexpected Codex CLI invocation');
    assert.deepEqual(fs.readdirSync(fakeHome), []);
  };

  runSync(targetPkg);
  assert.equal(fs.existsSync(argvPkg), false);
  assert.deepEqual(fs.readFileSync(privateDraft), draftContent);
  for (const file of staleFiles) {
    assert.equal(fs.existsSync(file), false, file);
  }

  const first = snapshotFiles(targetPkg);
  runSync(targetPkg);
  assert.deepEqual(snapshotFiles(targetPkg), first);

  runSync('');
  for (const output of [targetPkg, argvPkg]) {
    const skill = fs.readFileSync(path.join(output, 'skills/codex/SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: codex\n/);
    assert.ok(skill.includes('<skill-dir>/../../bin/cospan.mjs'));
    assertCodexManifests(output);
    assert.equal(
      fs.readFileSync(path.join(output, 'dsh/client.js'), 'utf8'),
      buildDshClientBundle()
    );
    assert.match(
      fs.readFileSync(path.join(output, 'assets/badges/npm-cospan.svg'), 'utf8'),
      /aria-label="npm: v\d+\.\d+\.\d+/
    );
  }

  for (const file of ['skills', '.codex-plugin', '.mcp.json', 'dsh/client.js']) {
    assert.equal(fs.existsSync(path.join(sourcePkg, file)), false, file);
  }
});

test('MCP schema and rendered host skills document default/max turn timeout ceiling', () => {
  const mcpPattern = new RegExp(
    `up to "${MAX_BACKGROUND_TIMEOUT}" \\(default "${DEFAULT_SEND_TIMEOUT}"\\).*cospan_continue`
  );
  for (const toolName of ['cospan_send', 'cospan_continue']) {
    const tool = TOOLS.find((t) => t.name === toolName);
    assert.ok(tool, `missing MCP tool ${toolName}`);
    assert.match(tool.inputSchema.properties.timeout.description, mcpPattern);
  }
  const codexNote =
    `default \`"${DEFAULT_SEND_TIMEOUT}"\`, max \`"${MAX_BACKGROUND_TIMEOUT}"\` per turn; ` +
    'use `cospan_continue` for longer runs';
  const agyNote =
    `defaults to \`${DEFAULT_SEND_TIMEOUT}\` ` + `(max \`${MAX_BACKGROUND_TIMEOUT}\` per turn)`;
  for (const targetId of MOUNTABLE_TARGET_IDS) {
    const codexSkill = renderCodexHostTargetSkill({ targetId, cospanBin: 'cospan' });
    assert.ok(codexSkill.includes(codexNote), `codex skill (${targetId}) missing timeout cap`);
    const agySkill = renderAgyHostTargetSkill({ targetId, cospanBin: 'cospan' });
    assert.ok(agySkill.includes(agyNote), `agy skill (${targetId}) missing timeout cap`);
  }
});

test('catalog matches harnesses, checked-in MCP metadata, and shared delegate bundle', () => {
  assert.deepEqual(Object.keys(HARNESSES), listActiveTargetIds());
  const checkedIn = fs.readFileSync(path.join(ROOT_DIR, 'src/mcp/targets-metadata.mjs'), 'utf8');
  assert.equal(
    checkedIn,
    renderMcpTargetsMetadataModule(),
    'src/mcp/targets-metadata.mjs drifted from catalog.mjs; run `npm run sync:bundles`'
  );
  assert.doesNotMatch(checkedIn, /eslint-disable/);
  for (const line of checkedIn.split('\n')) {
    assert.ok(line.length <= 100, `generated MCP metadata line exceeds 100 chars: ${line}`);
  }
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'skills/kiro')), false);
  const delegateSkill = fs.readFileSync(path.join(ROOT_DIR, 'skills/delegate/SKILL.md'), 'utf8');
  assert.match(delegateSkill, /kiro/i);
  const kiroRef = fs.readFileSync(
    path.join(ROOT_DIR, 'skills/delegate/references/kiro.md'),
    'utf8'
  );
  assert.match(kiroRef, /KIRO_BIN/);
  assert.match(kiroRef, /kiro-cli chat --list-models --format json/);
  assert.match(kiroRef, /--resume-id/);
  assert.match(kiroRef, /--sandbox/);
  assert.match(kiroRef, /best-effort/);

  // Non-forced installs mount delegate only when kiro is installed, never a dedicated skill.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-kiro-host-'));
  try {
    const coreDiscovered = { codex: { id: 'codex', installed: true, binary: FAKE_FILES.codex } };
    const withKiro = {
      ...coreDiscovered,
      kiro: { id: 'kiro', installed: true, binary: FAKE_FILES.kiro },
    };
    const agyNoKiro = installForAgyHost({
      discovered: coreDiscovered,
      pluginsRoot: path.join(tmp, 'agy-no'),
    });
    assert.equal(agyNoKiro.skills.includes('cospan-delegate'), false);
    const agyKiro = installForAgyHost({
      discovered: withKiro,
      pluginsRoot: path.join(tmp, 'agy-yes'),
    });
    assert.ok(agyKiro.skills.includes('cospan-delegate'));
    assert.equal(fs.existsSync(path.join(agyKiro.pluginDir, 'skills/cospan-kiro')), false);
    assert.ok(
      fs.existsSync(path.join(agyKiro.pluginDir, 'skills/cospan-delegate/references/kiro.md'))
    );

    const codexPkg = path.join(tmp, 'codex-yes');
    const codexKiro = installForCodexHost({
      discovered: withKiro,
      registerWithCodexCli: false,
      packageRoot: codexPkg,
      marketplaceRoot: path.join(tmp, 'market-yes'),
    });
    assert.ok(codexKiro.skills.includes('$cospan:delegate'));
    assert.equal(fs.existsSync(path.join(codexPkg, 'skills/kiro')), false);
    assert.ok(fs.existsSync(path.join(codexPkg, 'skills/delegate/references/kiro.md')));
  } finally {
    rmTree(tmp);
  }
});

function buildSyntheticCatalog() {
  const shared = (id, title, aliases, resume, permissionsNote) => ({
    id,
    displayName: `${title} CLI`,
    availability: 'implemented',
    support: 'best-effort',
    skill: 'shared',
    discovery: {
      envVar: `${id.toUpperCase()}_BIN`,
      binName: id,
      installHint: `Install ${title} and verify with \`${id} --version\`.`,
    },
    config: { modelShortcuts: id === 'alpha' ? ['fast'] : [], efforts: null },
    contracts: [{ args: ['--help'], requiredFlags: ['--json'] }],
    resume,
    docs: {
      title: `${title} (\`${id}\`)`,
      aliases,
      strengths: `Headless tasks via ${title}.`,
      ...(permissionsNote ? { permissionsNote } : {}),
    },
  });
  return [
    ...TARGET_CATALOG,
    shared(
      'alpha',
      'Alpha: Pro',
      ['Alpha: Agent'],
      { supported: true, flag: '--session' },
      'Rejects --restricted when native sandboxing is unavailable.'
    ),
    shared('beta', 'Beta', [], { supported: false }),
    { ...shared('planned', 'Planned', [], { supported: false }), availability: 'unimplemented' },
  ];
}

function parseQuotedFrontmatterDescription(markdown) {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  assert.ok(fm, 'missing YAML frontmatter');
  const descLine = fm[1].split('\n').find((line) => line.startsWith('description:'));
  assert.ok(descLine, 'missing description line');
  const rawScalar = descLine.slice('description:'.length).trim();
  assert.ok(rawScalar.startsWith('"') && rawScalar.endsWith('"'), 'expected quoted YAML scalar');
  return JSON.parse(rawScalar);
}

function assertMixedDelegateInstall(tmp, catalog) {
  const discovered = {
    codex: { id: 'codex', installed: true, binary: FAKE_FILES.codex },
    alpha: { id: 'alpha', installed: true, binary: '/fake/alpha' },
    beta: { id: 'beta', installed: false, binary: null },
  };
  for (const platform of ['darwin', 'win32']) {
    const agyRes = installForAgyHost({
      discovered,
      platform,
      catalog,
      pluginsRoot: path.join(tmp, `agy-${platform}`),
    });
    assert.deepEqual(agyRes.skills, [
      'cospan-codex',
      'cospan-delegate',
      'cospan-flow',
      'cospan-jobs',
    ]);
    assert.equal(fs.existsSync(path.join(agyRes.pluginDir, 'skills/cospan-alpha')), false);
    const skill = fs.readFileSync(
      path.join(agyRes.pluginDir, 'skills/cospan-delegate/SKILL.md'),
      'utf8'
    );
    const parsedDesc = parseQuotedFrontmatterDescription(skill);
    assert.match(parsedDesc, /Alpha: Pro.*alpha.*Alpha: Agent/);
    assert.doesNotMatch(skill, /\bbeta\b|\bplanned\b/i);
    if (platform === 'win32') assert.match(skill, /send --to <id> --wait/);
    else assert.doesNotMatch(skill, /send --to <id> --wait/);
    const alphaRef = fs.readFileSync(
      path.join(agyRes.pluginDir, 'skills/cospan-delegate/references/alpha.md'),
      'utf8'
    );
    assert.match(alphaRef, /best-effort/);
    assert.match(alphaRef, /ALPHA_BIN/);
    assert.match(alphaRef, /`fast`/);
    assert.match(alphaRef, /`--effort` is not supported/);
    assert.match(alphaRef, /--session/);
    assert.equal(
      fs.existsSync(path.join(agyRes.pluginDir, 'skills/cospan-delegate/references/beta.md')),
      false
    );
  }

  const codexPkg = path.join(tmp, 'codex-mixed');
  const codexRes = installForCodexHost({
    discovered,
    registerWithCodexCli: false,
    packageRoot: codexPkg,
    marketplaceRoot: path.join(tmp, 'market-mixed'),
    catalog,
  });
  assert.deepEqual(codexRes.skills, [
    '$cospan:codex',
    '$cospan:delegate',
    '$cospan:flow',
    'cospan:jobs',
  ]);
  assert.equal(fs.existsSync(path.join(codexPkg, 'skills/alpha')), false);
  const delegateMd = fs.readFileSync(path.join(codexPkg, 'skills/delegate/SKILL.md'), 'utf8');
  const codexDesc = parseQuotedFrontmatterDescription(delegateMd);
  assert.match(codexDesc, /\$cospan:delegate.*Alpha: Pro.*Alpha: Agent/);
  assert.match(delegateMd, /<skill-dir>\/references\/alpha\.md/);
  assert.doesNotMatch(delegateMd, /\bbeta\b|\bplanned\b/i);
}

test('shared delegate skill covers mixed, empty, forced installs and stale cleanup', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-delegate-'));
  t.after(() => rmTree(tmp));
  const catalog = buildSyntheticCatalog();
  assertMixedDelegateInstall(tmp, catalog);

  // Forced install mounts all implemented shared targets, excluding unimplemented entries.
  const forcedPkg = path.join(tmp, 'forced-pkg');
  const forcedMarket = path.join(tmp, 'forced-market');
  const forcedAgy = path.join(tmp, 'forced-agy');
  const agyForced = installForAgyHost({
    discovered: {},
    force: true,
    catalog,
    pluginsRoot: forcedAgy,
  });
  assert.ok(agyForced.skills.includes('cospan-delegate'));
  for (const id of ['alpha', 'beta']) {
    const refFile = path.join(agyForced.pluginDir, `skills/cospan-delegate/references/${id}.md`);
    assert.ok(fs.existsSync(refFile));
  }
  assert.equal(
    fs.existsSync(path.join(agyForced.pluginDir, 'skills/cospan-delegate/references/planned.md')),
    false
  );
  const betaRef = fs.readFileSync(
    path.join(agyForced.pluginDir, 'skills/cospan-delegate/references/beta.md'),
    'utf8'
  );
  assert.match(betaRef, /not supported/);
  assert.match(betaRef, /Verify target-specific/);
  assert.doesNotMatch(betaRef, /Honors `--readonly`/);

  // Stale src/mcp/targets-metadata.mjs in packageRoot must not leak into marketplace MCP.
  const coreOnlyCatalog = TARGET_CATALOG.filter((spec) => spec.skill === 'dedicated');
  const staleMetaPath = path.join(forcedPkg, 'src/mcp/targets-metadata.mjs');
  fs.mkdirSync(path.dirname(staleMetaPath), { recursive: true });
  fs.writeFileSync(staleMetaPath, 'export const TARGET_ENUM = ["stale"];\n');
  const codexForcedCore = installForCodexHost({
    discovered: {},
    force: true,
    registerWithCodexCli: false,
    packageRoot: forcedPkg,
    marketplaceRoot: forcedMarket,
    catalog: coreOnlyCatalog,
  });
  assert.equal(codexForcedCore.skills.includes('$cospan:delegate'), false);
  const codexForced = installForCodexHost({
    discovered: {},
    force: true,
    registerWithCodexCli: false,
    packageRoot: forcedPkg,
    marketplaceRoot: forcedMarket,
  });
  assert.equal(codexForced.skills.includes('$cospan:delegate'), true);
  assert.ok(fs.existsSync(path.join(forcedPkg, 'skills/delegate/references/kiro.md')));
  assert.equal(
    fs.readFileSync(path.join(forcedMarket, 'plugins/cospan/mcp/targets-metadata.mjs'), 'utf8'),
    renderMcpTargetsMetadataModule()
  );

  const codexForcedShared = installForCodexHost({
    discovered: {},
    force: true,
    registerWithCodexCli: false,
    packageRoot: forcedPkg,
    marketplaceRoot: forcedMarket,
    catalog,
  });
  assert.ok(codexForcedShared.skills.includes('$cospan:delegate'));
  assert.ok(fs.existsSync(path.join(forcedPkg, 'skills/delegate/references/beta.md')));

  // Empty shared reinstall removes stale delegate skill cleanly across both hosts.
  const onlyCodex = {
    codex: { id: 'codex', installed: true, binary: FAKE_FILES.codex },
  };
  const agyEmpty = installForAgyHost({ discovered: onlyCodex, catalog, pluginsRoot: forcedAgy });
  assert.equal(agyEmpty.skills.includes('cospan-delegate'), false);
  assert.equal(fs.existsSync(path.join(agyEmpty.pluginDir, 'skills/cospan-delegate')), false);

  const codexEmpty = installForCodexHost({
    discovered: onlyCodex,
    registerWithCodexCli: false,
    packageRoot: forcedPkg,
    marketplaceRoot: forcedMarket,
    catalog,
  });
  assert.equal(codexEmpty.skills.includes('$cospan:delegate'), false);
  assert.equal(fs.existsSync(path.join(forcedPkg, 'skills/delegate')), false);
  assert.equal(fs.existsSync(path.join(forcedMarket, 'plugins/cospan/skills/delegate')), false);

  // syncRepositoryBundle preserves unrelated user skills (including an unrelated skills/delegate),
  // refuses colliding with an unrelated skills/delegate when shared targets are enabled,
  // and removes stale generated dedicated/delegate dirs for known catalog targets only.
  const syncPkg = path.join(tmp, 'sync-stale');
  const draft = path.join(syncPkg, 'skills/private-draft/SKILL.md');
  const userDelegate = path.join(syncPkg, 'skills/delegate/SKILL.md');
  fs.mkdirSync(path.dirname(draft), { recursive: true });
  fs.mkdirSync(path.dirname(userDelegate), { recursive: true });
  const draftBody = '---\nname: private-draft\n---\n\n# $cospan:private-draft — Delegate to X\n';
  fs.writeFileSync(draft, draftBody);
  fs.writeFileSync(userDelegate, '---\nname: delegate\n---\n\n# User custom delegate\n');
  syncRepositoryBundle({ packageRoot: syncPkg, catalog: coreOnlyCatalog });
  assert.equal(
    fs.readFileSync(userDelegate, 'utf8'),
    '---\nname: delegate\n---\n\n# User custom delegate\n'
  );
  assert.ok(fs.existsSync(draft), 'unrelated skill dir must not be scanned or deleted by heading');

  const demotedCatalog = catalog.map((spec) =>
    spec.id === 'grok' ? { ...spec, skill: 'shared' } : spec
  );
  assert.throws(() => syncRepositoryBundle({ packageRoot: syncPkg, catalog: demotedCatalog }), {
    message: /Refusing to overwrite non-cospan delegate skill directory/,
  });
  assert.equal(
    fs.readFileSync(userDelegate, 'utf8'),
    '---\nname: delegate\n---\n\n# User custom delegate\n'
  );
  fs.rmSync(path.dirname(userDelegate), { recursive: true, force: true });

  syncRepositoryBundle({ packageRoot: syncPkg, catalog: demotedCatalog });
  assert.equal(fs.existsSync(path.join(syncPkg, 'skills/grok')), false);
  assert.ok(fs.existsSync(path.join(syncPkg, 'skills/delegate/references/grok.md')));
  const unimplCatalog = coreOnlyCatalog.map((spec) =>
    spec.id === 'dsh' ? { ...spec, availability: 'unimplemented' } : spec
  );
  syncRepositoryBundle({ packageRoot: syncPkg, catalog: unimplCatalog });
  assert.equal(fs.existsSync(path.join(syncPkg, 'skills/delegate')), false);
  assert.equal(fs.existsSync(path.join(syncPkg, 'skills/dsh')), false);
  assert.ok(fs.existsSync(path.join(syncPkg, 'skills/grok/SKILL.md')));
  assert.ok(fs.existsSync(draft));
});

test('MCP schema, skills, and tools distinguish omitted, true, and false restricted', async (t) => {
  for (const name of ['cospan_send', 'cospan_continue', 'cospan_ask', 'cospan_flow']) {
    const desc = TOOLS.find((tool) => tool.name === name).inputSchema.properties.restricted
      .description;
    assert.doesNotMatch(desc, /false\/omitted/i, name);
    assert.match(desc, /Omit to/i, name);
    assert.match(desc, /false explicitly forces `--unrestricted`/i, name);
  }
  const sendReadonlyDesc = TOOLS.find((tool) => tool.name === 'cospan_send').inputSchema.properties
    .readonly.description;
  assert.match(sendReadonlyDesc, /Independent of `restricted`/i);

  const codexAgy = renderCodexHostTargetSkill({ targetId: 'agy', cospanBin: 'cospan' });
  const agyAgy = renderAgyHostTargetSkill({ targetId: 'agy', cospanBin: 'cospan' });
  assert.match(codexAgy, /readonly.*independent/i);
  assert.match(codexAgy, /`false` explicitly forces `--unrestricted`/);
  assert.match(codexAgy, /permission denial/i);
  assert.match(agyAgy, /Permissions \(independent of `--readonly`\)/);
  assert.match(agyAgy, /permission denial/i);

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-mcp-perm-'));
  const cfgDir = `${repo}-cfg`;
  t.after(() => {
    rmTree(repo);
    rmTree(cfgDir);
  });
  spawnSync('git', ['init', '-q'], { cwd: repo });
  fs.mkdirSync(path.join(repo, '.cospan'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.cospan', 'config.json'), '{"permissions":"restricted"}\n');

  const env = { ...FAKE_BIN_ENV, COSPAN_HOME: cfgDir, COSPAN_CONFIG_DIR: cfgDir };
  const runTurn = async (tool, args, extraEnv = {}) => {
    const started = await callTool(COSPAN_BIN, tool, args, { env: { ...env, ...extraEnv } });
    assert.equal(started.isError, false, started.content[0].text);
    const meta = JSON.parse(started.content[0].text);
    const waited = await callTool(
      COSPAN_BIN,
      'cospan_wait',
      { cwd: repo, id: meta.job_id, timeout: '10s' },
      { env }
    );
    return { meta, waited };
  };

  // Send: omitted uses config "restricted"; true forces restricted; false forces unrestricted
  const sendOmitted = await runTurn('cospan_send', {
    cwd: repo,
    to: 'agy',
    readonly: true,
    prompt: 'send omitted',
  });
  assert.equal(sendOmitted.meta.permissions, 'restricted');
  assert.match(sendOmitted.waited.content[0].text, /mode=plan skip_perms=false sandbox=true/);

  const sendTrue = await runTurn(
    'cospan_send',
    { cwd: repo, to: 'agy', readonly: true, restricted: true, prompt: 'send denied' },
    { FAKE_AGY_DENIED_MODE: 'preamble' }
  );
  assert.equal(sendTrue.meta.permissions, 'restricted');
  assert.equal(sendTrue.waited.isError, false);
  assert.match(sendTrue.waited.content[0].text, /exit_code=5 status=attention/);
  assert.match(sendTrue.waited.content[0].text, /reason=permission_denied/);

  const sendFalse = await runTurn('cospan_send', {
    cwd: repo,
    to: 'agy',
    readonly: true,
    restricted: false,
    prompt: 'send false',
  });
  assert.equal(sendFalse.meta.permissions, 'unrestricted');
  assert.match(sendFalse.waited.content[0].text, /mode=plan skip_perms=true sandbox=false/);

  // Continue from explicitly restricted job: omitted inherits restricted; true stays restricted;
  // false explicitly forces unrestricted. Remove workspace config first to prove inheritance.
  fs.rmSync(path.join(repo, '.cospan', 'config.json'));
  const contOmitted = await runTurn('cospan_continue', {
    cwd: repo,
    id: sendTrue.meta.job_id,
    prompt: 'continue omitted',
  });
  assert.equal(contOmitted.meta.permissions, 'restricted');
  assert.match(contOmitted.waited.content[0].text, /sandbox=true resumed=true/);

  const contTrue = await runTurn('cospan_continue', {
    cwd: repo,
    id: sendTrue.meta.job_id,
    restricted: true,
    prompt: 'continue true',
  });
  assert.equal(contTrue.meta.permissions, 'restricted');
  assert.match(contTrue.waited.content[0].text, /sandbox=true resumed=true/);

  const contFalse = await runTurn('cospan_continue', {
    cwd: repo,
    id: sendTrue.meta.job_id,
    restricted: false,
    prompt: 'continue false',
  });
  assert.equal(contFalse.meta.permissions, 'unrestricted');
  assert.match(contFalse.waited.content[0].text, /skip_perms=true sandbox=false resumed=true/);
});
