import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildDshClientBundle } from '../../src/hosts/install/dsh-client-sync.mjs';
import {
  MOUNTABLE_TARGET_IDS,
  renderAgyHostTargetSkill,
  renderCodexHostTargetSkill,
} from '../../src/hosts/install/templates.mjs';
import { TOOLS } from '../../src/mcp/tools.mjs';
import { DEFAULT_SEND_TIMEOUT, MAX_BACKGROUND_TIMEOUT } from '../../src/runtime/jobs/contract.mjs';
import { FAKE_FILES, ROOT_DIR } from '../helpers/paths.mjs';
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
    '$cospan:flow',
    'cospan:jobs',
  ]);
  for (const id of [...MOUNTABLE_TARGET_IDS, 'flow', 'jobs']) {
    const skill = fs.readFileSync(path.join(packageRoot, 'skills', id, 'SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: /, id);
  }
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
      AGY_BIN: FAKE_FILES.agy,
      CODEX_BIN: codexBin,
      CLAUDE_BIN: FAKE_FILES.claude,
      DSH_BIN: FAKE_FILES.dsh,
      GROK_BIN: FAKE_FILES.grok,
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
