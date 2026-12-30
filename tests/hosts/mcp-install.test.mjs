import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import {
  durationToMs,
  JOB_EXIT_CODES,
  main,
  parseCliArgs,
  repoRoot,
  workspaceStateDir,
} from '../../src/cli.mjs';
import { installForAgyHost, installForCodexHost } from '../../src/hosts/install/installer.mjs';
import { MOUNTABLE_TARGET_IDS } from '../../src/hosts/install/templates.mjs';
import { TARGET_EFFORTS, TARGET_MODEL_SHORTCUTS } from '../../src/runtime/targets/config.mjs';
import { listWorkspaceBoard } from '../../src/hosts/sidebar/state.mjs';
import { apply as applyDshPlugin } from '../../dsh/index.mjs';
import { FAKE_BIN_ENV, FAKE_FILES, MCP_SERVER } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

function openMcpSession(serverPath, env = process.env) {
  const child = spawn(process.execPath, [serverPath], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise((resolve) => child.once('close', resolve));
  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });
  let nextId = 1;
  return {
    rpc: (method, params) =>
      new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      }),
    async close() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await Promise.race([closed, new Promise((r) => setTimeout(r, 3000))]);
    },
  };
}

function assertSkillEffortQualifier(text, id) {
  const { qualifier } = TARGET_EFFORTS[id];
  if (!qualifier) return;
  assert.ok(text.includes(`(${qualifier})`), `${id} skill must include qualifier "(${qualifier})"`);
}

function assertVerbatimSkillContract(skillText, targetId) {
  const frontmatterMatch = /^---\n([\s\S]*?)\n---\n/.exec(skillText);
  assert.ok(frontmatterMatch, `${targetId} SKILL.md must include YAML frontmatter`);
  const descLine = frontmatterMatch[1].split('\n').find((line) => line.startsWith('description:'));
  assert.ok(descLine, `${targetId} frontmatter must include description`);
  for (const shortcut of TARGET_MODEL_SHORTCUTS[targetId]) {
    assert.ok(
      descLine.includes(shortcut),
      `${targetId} frontmatter description must include shortcut "${shortcut}"`
    );
    assert.ok(
      skillText.includes(`\`${shortcut}\``),
      `${targetId} skill body must list shortcut "${shortcut}"`
    );
  }
  for (const effort of TARGET_EFFORTS[targetId].values) {
    assert.ok(
      skillText.includes(`\`${effort}\``),
      `${targetId} skill body must list effort "${effort}"`
    );
  }
  assertSkillEffortQualifier(skillText, targetId);
  assert.match(skillText, /verbatim/i);
  assert.match(skillText, /Never guess or expand version numbers/i);
  assert.match(skillText, /append effort suffixes/i);
  assert.doesNotMatch(
    skillText,
    /gpt-6\.[123]-|gpt-6-|gpt-5\.3-codex-spark|gemini-3\.8-|gemini-4-|gemini-helium|claude-opus-5-5|claude-sonnet-5-5|Opus 5\.5|Sonnet 5\.5|deepseek-flash|deepseek-v4-pro|deepseek-chat|deepseek-reasoner|grok-4\./
  );
}

const SHARED_TARGET_REFS = [
  {
    ownerId: 'agy',
    relPath: 'claude-models.md',
    patterns: [
      /SKILL\.md/,
      /opus/,
      /sonnet/,
      /helium/,
      /--readonly/,
      /readonly: true/,
      /strictly factual and neutral/,
      /xhigh/,
    ],
    forbid: /claude-opus-5|claude-sonnet-5|gemini-4-|gemini-helium|cospan_send|send --to agy/,
  },
  {
    ownerId: 'grok',
    relPath: 'live-search.md',
    patterns: [
      /SKILL\.md/,
      /web_search/,
      /x_keyword_search/,
      /--readonly/,
      /readonly: true/,
      /grok login/,
    ],
    forbid: /grok-4\.|image_gen|image_to_video|cospan_send|send --to grok/,
  },
];

function assertReferenceExclusive(skillsRoot, prefix, relPath, ownerId, patterns, rejectRe) {
  for (const id of ['agy', 'codex', 'claude', 'dsh', 'grok']) {
    const refPath = path.join(skillsRoot, `${prefix}${id}`, 'references', relPath);
    assert.equal(fs.existsSync(refPath), id === ownerId);
  }
  const ref = fs.readFileSync(
    path.join(skillsRoot, `${prefix}${ownerId}`, 'references', relPath),
    'utf8'
  );
  for (const re of patterns) assert.match(ref, re);
  if (rejectRe) assert.doesNotMatch(ref, rejectRe);
}

function assertSharedReferences(skillsRoot, prefix, drawPatterns) {
  for (const { ownerId, relPath, patterns, forbid } of SHARED_TARGET_REFS) {
    const skillPath = path.join(skillsRoot, `${prefix}${ownerId}`, 'SKILL.md');
    assert.ok(fs.readFileSync(skillPath, 'utf8').includes(`references/${relPath}`));
    assertReferenceExclusive(skillsRoot, prefix, relPath, ownerId, patterns, forbid);
  }
  assertReferenceExclusive(skillsRoot, prefix, 'draw.md', 'codex', drawPatterns);
}

function assertRenderedCodexSkills(codexPkgRoot) {
  const skillsRoot = path.join(codexPkgRoot, 'skills');
  for (const id of ['agy', 'codex', 'claude', 'dsh', 'grok']) {
    assertVerbatimSkillContract(fs.readFileSync(path.join(skillsRoot, id, 'SKILL.md'), 'utf8'), id);
  }
  const agySkill = fs.readFileSync(path.join(skillsRoot, 'agy', 'SKILL.md'), 'utf8');
  assert.match(agySkill, /<skill-dir>\/\.\.\/\.\.\/bin\/cospan\.mjs/);
  assert.match(agySkill, /Batch vs\. separate `cospan_wait`/);
  assertSharedReferences(skillsRoot, '', [
    /\$imagegen/,
    /cospan_send/,
    /cospan_continue/,
    /Explicit opt-in only/,
  ]);
}

function assertAgyReferences(agyPluginDir, platform = process.platform) {
  const skillsRoot = path.join(agyPluginDir, 'skills');
  for (const id of MOUNTABLE_TARGET_IDS) {
    const content = fs.readFileSync(path.join(skillsRoot, `cospan-${id}`, 'SKILL.md'), 'utf8');
    assertSkillEffortQualifier(content, id);
    assert.ok(
      content.includes(`--effort <${TARGET_EFFORTS[id].values.join('|')}>`),
      `cospan-${id} skill must advertise --effort <${TARGET_EFFORTS[id].values.join('|')}>`
    );
  }
  const agyCodexSkill = fs.readFileSync(path.join(skillsRoot, 'cospan-codex', 'SKILL.md'), 'utf8');
  assert.match(agyCodexSkill, /references\/draw\.md/);
  assert.match(agyCodexSkill, /only when explicitly requested via Codex/i);
  const agyJobsSkill = fs.readFileSync(path.join(skillsRoot, 'cospan-jobs', 'SKILL.md'), 'utf8');
  assert.match(agyJobsSkill, /send --to <target> --wait/);
  assertSharedReferences(skillsRoot, 'cospan-', [
    /\$imagegen/,
    /--effort low/,
    /Explicit opt-in only/,
  ]);
  const agyFlow = fs.readFileSync(path.join(skillsRoot, 'cospan-flow', 'SKILL.md'), 'utf8');
  for (const id of Object.keys(FAKE_FILES)) assert.ok(agyFlow.includes(`\`${id}\``));
  assert.match(agyFlow, /`grok\//);
  const agyDraw = fs.readFileSync(path.join(skillsRoot, 'cospan-codex/references/draw.md'), 'utf8');
  if (platform === 'win32') {
    assert.match(agyCodexSkill, /send --to codex --wait/);
    assert.match(agyCodexSkill, /continue --id <job-id> --wait/);
    assert.match(agyCodexSkill, /Never split `send` and `wait`/);
    assert.match(agyDraw, /send --to codex --wait --effort low/);
    assert.match(agyFlow, /flow <name-or-path> --wait --prompt/);
  } else {
    assert.match(agyCodexSkill, /Batch vs\. separate `wait`/);
    assert.match(agyCodexSkill, /Single-command option \(`--wait`\)/);
    assert.doesNotMatch(agyCodexSkill, /send --to codex --wait/);
    assert.doesNotMatch(agyDraw, /send --to codex --wait/);
    assert.doesNotMatch(agyFlow, /flow <name-or-path> --wait --prompt/);
  }
}
const MCP_CWD_SCHEMA_RE = /^(?:\.\/|\$\{PLUGIN_ROOT\}(?:\/|$)|\$\{PLUGIN_DATA\}(?:\/|$))/;

async function assertMarketplaceMcpLaunch(marketPluginRoot, marketServer, cfgDir) {
  const launchCwd = path.resolve(marketPluginRoot, marketServer.cwd);
  if (process.platform !== 'win32') {
    const launcherPath = path.join(marketPluginRoot, 'mcp', 'run-mcp.sh');
    assert.ok(fs.existsSync(launcherPath), 'marketplace run-mcp.sh must exist');
    assert.notEqual(fs.statSync(launcherPath).mode & 0o111, 0, 'run-mcp.sh must be executable');
  }

  const child = spawn(marketServer.command, marketServer.args || [], {
    cwd: launchCwd,
    env: {
      ...process.env,
      COSPAN_HOME: cfgDir,
      COSPAN_CONFIG_DIR: cfgDir,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const childClosed = new Promise((resolve) => child.once('close', resolve));
  try {
    const init = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('marketplace MCP initialize timeout')), 5000);
      child.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          clearTimeout(timer);
          resolve(JSON.parse(line));
          return;
        }
      });
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'codex-mcp-client', version: '1.0.0' },
          },
        }) + '\n'
      );
    });
    assert.equal(init.result.serverInfo.name, 'cospan');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
    }
    await Promise.race([childClosed, new Promise((r) => setTimeout(r, 3000))]);
  }
}

test('host installer mounts all detected targets and adheres to host schemas', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-install-'));
  try {
    const mkTarget = (id, binary, version) => ({
      id,
      installed: true,
      binary,
      version,
    });
    const discovered = {
      agy: mkTarget('agy', FAKE_FILES.agy, '1.5.5-fake'),
      codex: mkTarget('codex', FAKE_FILES.codex, '0.167.2-fake'),
      claude: mkTarget('claude', FAKE_FILES.claude, '2.1.322-fake'),
      dsh: mkTarget('dsh', FAKE_FILES.dsh, '0.2.2-rc.1-fake'),
      grok: mkTarget('grok', FAKE_FILES.grok, '1.0.93-fake'),
    };

    const agyPluginsRoot = path.join(tmp, 'agy-plugins');
    const agyRes = installForAgyHost({ discovered, pluginsRoot: agyPluginsRoot });
    const targets = ['agy', 'codex', 'claude', 'dsh', 'grok'];
    assert.deepEqual(agyRes.skills, [
      ...targets.map((t) => `cospan-${t}`),
      'cospan-flow',
      'cospan-jobs',
    ]);
    assert.ok(fs.existsSync(path.join(agyRes.pluginDir, 'skills', 'cospan-flow', 'SKILL.md')));
    for (const id of targets) {
      const p = path.join(agyRes.pluginDir, 'skills', `cospan-${id}`, 'SKILL.md');
      assertVerbatimSkillContract(fs.readFileSync(p, 'utf8'), id);
    }
    assertAgyReferences(agyRes.pluginDir);
    const otherPlatform = process.platform === 'win32' ? 'darwin' : 'win32';
    const otherRes = installForAgyHost({
      discovered,
      platform: otherPlatform,
      pluginsRoot: path.join(tmp, `agy-plugins-${otherPlatform}`),
    });
    assertAgyReferences(otherRes.pluginDir, otherPlatform);

    const agyManifest = JSON.parse(
      fs.readFileSync(path.join(agyRes.pluginDir, 'plugin.json'), 'utf8')
    );
    const allowedAgyKeys = new Set(
      (
        'name description logo suggestedPrompts displayName version author homepage ' +
        'repository disabled'
      ).split(' ')
    );
    for (const key of Object.keys(agyManifest)) {
      assert.ok(allowedAgyKeys.has(key), `unexpected top-level key in agy plugin.json: ${key}`);
    }

    const codexPkgRoot = path.join(tmp, 'codex-pkg');
    fs.mkdirSync(path.join(codexPkgRoot, 'src', 'mcp'), { recursive: true });
    fs.copyFileSync(MCP_SERVER, path.join(codexPkgRoot, 'src', 'mcp', 'cospan-mcp.mjs'));
    const marketRoot = path.join(tmp, 'codex-market');

    const codexRes = installForCodexHost({
      discovered,
      registerWithCodexCli: false,
      packageRoot: codexPkgRoot,
      marketplaceRoot: marketRoot,
    });
    assert.deepEqual(codexRes.skills, [
      ...targets.map((t) => `$cospan:${t}`),
      '$cospan:flow',
      'cospan:jobs',
    ]);
    assert.ok(fs.existsSync(path.join(codexPkgRoot, 'skills', 'flow', 'SKILL.md')));
    const codexPlugin = JSON.parse(
      fs.readFileSync(path.join(codexPkgRoot, '.codex-plugin', 'plugin.json'), 'utf8')
    );
    assert.match(codexPlugin.description, /\$cospan:flow/);
    assert.match(codexPlugin.description, /\$cospan:grok/);
    assertRenderedCodexSkills(codexPkgRoot);

    const mcpJson = JSON.parse(fs.readFileSync(path.join(codexPkgRoot, '.mcp.json'), 'utf8'));
    assert.equal(mcpJson.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
    assert.equal(mcpJson.mcpServers.cospan.command, 'node');
    assert.equal(mcpJson.mcpServers.cospan.cwd, './');
    assert.match(mcpJson.mcpServers.cospan.cwd, MCP_CWD_SCHEMA_RE);
    assert.deepEqual(mcpJson.mcpServers.cospan.args, ['src/mcp/cospan-mcp.mjs']);

    const marketPluginRoot = path.join(marketRoot, 'plugins', 'cospan');
    const marketMcpJson = JSON.parse(
      fs.readFileSync(path.join(marketPluginRoot, '.mcp.json'), 'utf8')
    );
    const marketServer = marketMcpJson.mcpServers.cospan;
    assert.equal(marketServer.cwd, './');
    assert.match(marketServer.cwd, MCP_CWD_SCHEMA_RE);
    if (process.platform === 'win32') {
      assert.equal(marketServer.command, 'node');
      assert.deepEqual(marketServer.args, ['mcp/cospan-mcp.mjs']);
    } else {
      assert.equal(marketServer.command, './mcp/run-mcp.sh');
      assert.equal(marketServer.args, undefined);
    }
    const marketMcpEntry = path.join(marketPluginRoot, 'mcp', 'cospan-mcp.mjs');
    assert.ok(fs.existsSync(marketMcpEntry));
    assert.ok(fs.existsSync(path.join(marketPluginRoot, 'mcp', 'tools.mjs')));
    assert.ok(fs.existsSync(path.join(marketPluginRoot, 'mcp', 'flow-tool.mjs')));
    assert.ok(fs.existsSync(path.join(marketPluginRoot, 'mcp', 'exec.mjs')));
    await assertMarketplaceMcpLaunch(marketPluginRoot, marketServer, path.join(tmp, 'mcp-cfg'));
    const marketMcp = openMcpSession(marketMcpEntry);
    try {
      const mList = await marketMcp.rpc('tools/list', {});
      assert.ok(mList.result.tools.some((t) => t.name === 'cospan_send'));
      assert.ok(mList.result.tools.some((t) => t.name === 'cospan_flow'));
      const mCall = await marketMcp.rpc('tools/call', {
        name: 'cospan_flow',
        arguments: { cwd: marketPluginRoot, list: true },
      });
      assert.equal(mCall.result.isError, false);
    } finally {
      await marketMcp.close();
    }
    assert.equal(durationToMs('5m'), 300000);
    assert.equal(JOB_EXIT_CODES.done, 0);
    for (const fn of [parseCliArgs, repoRoot, workspaceStateDir, main])
      assert.equal(typeof fn, 'function');
  } finally {
    rmTree(tmp);
  }
});

test('Antigravity reinstall preserves sidecar directories and atomically replaces JSON', () => {
  const pluginsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-agy-install-'));
  try {
    const options = { discovered: {}, pluginsRoot };
    const { pluginDir, sidecar } = installForAgyHost(options);
    const sidecarDir = path.dirname(sidecar);
    const siblingDir = path.join(pluginDir, 'sidecars', 'third_party');
    fs.mkdirSync(siblingDir);
    const siblingManifest = path.join(siblingDir, 'sidecar.json');
    fs.writeFileSync(siblingManifest, '{}\n');
    const inode = fs.statSync(sidecarDir).ino;
    const manifest = fs.readFileSync(sidecar, 'utf8');
    const previousManifest = '{"display_name":"Previous Cospan"}\n';
    fs.writeFileSync(sidecar, previousManifest);

    installForAgyHost(options);
    assert.equal(fs.statSync(sidecarDir).ino, inode);
    assert.equal(fs.readFileSync(siblingManifest, 'utf8'), '{}\n');
    assert.equal(fs.readFileSync(sidecar, 'utf8'), manifest);

    fs.writeFileSync(sidecar, previousManifest);
    const renameSync = fs.renameSync;
    const renameError = Object.assign(new Error('sidecar rename failed'), { code: 'EIO' });
    fs.renameSync = (source, destination) => {
      if (destination === sidecar) {
        assert.equal(path.dirname(source), sidecarDir);
        assert.equal(path.extname(source), '.tmp');
        assert.equal(fs.readFileSync(source, 'utf8'), manifest);
        assert.equal(fs.readFileSync(sidecar, 'utf8'), previousManifest);
        throw renameError;
      }
      return renameSync(source, destination);
    };
    try {
      assert.throws(() => installForAgyHost(options), renameError);
    } finally {
      fs.renameSync = renameSync;
    }
    assert.equal(fs.readFileSync(sidecar, 'utf8'), previousManifest);
    assert.deepEqual(fs.readdirSync(sidecarDir), ['sidecar.json']);
  } finally {
    rmTree(pluginsRoot);
  }
});

test('dsh Cordis bundle registers cospan-* skills and native cospan_* tools', async () => {
  let registeredSkillProvider = null;
  const registeredDshTools = [];
  applyDshPlugin({
    inject(deps, fn) {
      if (deps[0] === 'skills') {
        fn({
          effect: (cb) => cb(),
          skills: { registerProvider: (factory) => (registeredSkillProvider = factory()) },
        });
      } else if (deps[0] === 'tools') {
        fn({
          get: () => null,
          tools: { register: (t) => registeredDshTools.push(t) },
        });
      }
    },
  });
  assert.ok(registeredSkillProvider);
  const dshSkills = await registeredSkillProvider.list();
  for (const { ownerId, relPath } of SHARED_TARGET_REFS) {
    const cand = dshSkills.find(
      (s) => s.name === `cospan-${ownerId}` && s.invocation.userInvocable === true
    );
    assert.ok(cand);
    assert.ok(fs.existsSync(path.join(cand.resourceBase.path, 'references', relPath)));
    const hydrated = await registeredSkillProvider.get(cand);
    assert.ok(hydrated.content.includes(`/references/${relPath}`));
  }
  assert.ok(dshSkills.some((s) => s.name === 'cospan-flow' && s.invocation.userInvocable === true));
  const dshDel = dshSkills.find((s) => s.name === 'cospan-delegate' && s.invocation.userInvocable);
  assert.ok(dshDel);
  for (const id of ['kiro', 'pi']) {
    assert.ok(fs.existsSync(path.join(dshDel.resourceBase.path, `references/${id}.md`)));
    assert.ok(!dshSkills.some((skill) => skill.name === `cospan-${id}`));
  }
  assert.ok(
    dshSkills.some((s) => s.name === 'cospan-jobs' && s.invocation.userInvocable === false)
  );
  assert.ok(registeredDshTools.some((t) => t.name === 'cospan_send'));
  assert.ok(registeredDshTools.some((t) => t.name === 'cospan_wait'));
  assert.ok(registeredDshTools.some((t) => t.name === 'cospan_flow'));
});

function assertMcpModelDescriptionContract(description) {
  assert.match(description, /verbatim/i);
  assert.match(description, /never guess version numbers/i);
  for (const shortcuts of Object.values(TARGET_MODEL_SHORTCUTS)) {
    for (const shortcut of shortcuts) {
      const escaped = shortcut.replaceAll('.', '\\.');
      assert.match(
        description,
        new RegExp(`(^|[^a-z0-9._-])${escaped}([^a-z0-9._-]|$)`, 'i'),
        `MCP model description must include active shortcut "${shortcut}"`
      );
    }
  }
}

function assertMcpEffortContract(effortProp) {
  assert.equal(TARGET_EFFORTS.codex.qualifier, '`persistent` on `astra`');
  const expectedUnion = new Set(Object.values(TARGET_EFFORTS).flatMap((spec) => spec.values));
  assert.deepEqual(
    new Set(effortProp.enum),
    expectedUnion,
    'MCP EFFORT_ENUM must match the exact union of TARGET_EFFORTS values'
  );
  for (const [id, { values, qualifier }] of Object.entries(TARGET_EFFORTS)) {
    const note = qualifier ? ` (${qualifier.replaceAll('`', '')})` : '';
    const segment = `${id}: ${values.join('|')}${note}`;
    assert.ok(
      effortProp.description.includes(segment),
      `MCP effort description must include "${segment}"`
    );
  }
}

test('stdio MCP server handles initialize, tools/list, cospan_send, and cospan_wait', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-mcp-repo-'));
  spawnSync('git', ['init', '-q'], { cwd: repo });

  const mcp = openMcpSession(MCP_SERVER, {
    ...process.env,
    ...FAKE_BIN_ENV,
    COSPAN_HOME: `${repo}-cfg`,
    COSPAN_CONFIG_DIR: `${repo}-cfg`,
    COSPAN_CALLER_HOST: '',
  });
  const { rpc } = mcp;

  try {
    const init = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'codex-mcp-client', version: '1.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'cospan');

    const list = await rpc('tools/list', {});
    const sendTool = list.result.tools.find((t) => t.name === 'cospan_send');
    assert.ok(sendTool);
    assertMcpModelDescriptionContract(sendTool.inputSchema.properties.model.description);
    for (const toolName of ['cospan_send', 'cospan_continue', 'cospan_ask']) {
      const tool = list.result.tools.find((t) => t.name === toolName);
      assert.ok(tool, `missing MCP tool ${toolName}`);
      assertMcpEffortContract(tool.inputSchema.properties.effort);
      assert.ok(['kiro', 'pi'].every((id) => tool.inputSchema.properties.to.enum.includes(id)));
    }
    const waitTool = list.result.tools.find((t) => t.name === 'cospan_wait');
    assert.ok(waitTool);
    assert.equal(waitTool.inputSchema.properties.ids.type, 'array');
    assert.deepEqual(waitTool.inputSchema.required, ['cwd']);
    const flowTool = list.result.tools.find((t) => t.name === 'cospan_flow');
    assert.ok(flowTool);
    assert.match(flowTool.description, /\.cospan\/flows\/<name>\/flow\.mjs/);

    const sendCall = await rpc('tools/call', {
      name: 'cospan_send',
      arguments: {
        cwd: repo,
        to: 'agy',
        readonly: true,
        prompt: 'Verify MCP delegation path',
      },
    });
    assert.equal(sendCall.result.isError, false, JSON.stringify(sendCall));
    const sendInfo = JSON.parse(sendCall.result.content[0].text);
    assert.match(sendInfo.job_id, /^agy-/);

    const waitCall = await rpc('tools/call', {
      name: 'cospan_wait',
      arguments: {
        cwd: repo,
        id: sendInfo.job_id,
        timeout: '10s',
      },
    });
    assert.equal(waitCall.result.isError, false);
    assert.match(waitCall.result.content[0].text, /exit_code=0 status=done/);
    assert.match(waitCall.result.content[0].text, /Verify MCP delegation path/);

    const sendCall2 = await rpc('tools/call', {
      name: 'cospan_send',
      arguments: { cwd: repo, to: 'pi', readonly: true, prompt: 'Verify MCP batch wait' },
    });
    const sendInfo2 = JSON.parse(sendCall2.result.content[0].text);
    const batchWait = await rpc('tools/call', {
      name: 'cospan_wait',
      arguments: { cwd: repo, ids: [sendInfo.job_id, sendInfo2.job_id], timeout: '10s' },
    });
    assert.equal(batchWait.result.isError, false);
    assert.match(batchWait.result.content[0].text, /exit_code=0 status=done/);
    assert.match(batchWait.result.content[0].text, /Verify MCP delegation path/);
    assert.match(batchWait.result.content[0].text, /pi_model=inherit thinking=inherit/);
    assert.match(batchWait.result.content[0].text, /Verify MCP batch wait/);

    const emptyBatch = await rpc('tools/call', {
      name: 'cospan_wait',
      arguments: { cwd: repo, ids: [], timeout: '5s' },
    });
    assert.equal(emptyBatch.result.isError, true);

    const prevHome = process.env.COSPAN_HOME;
    process.env.COSPAN_HOME = `${repo}-cfg`;
    try {
      const board = listWorkspaceBoard(repo);
      assert.equal(board.jobs[0].caller_host, 'codex-mcp-client');
    } finally {
      if (prevHome === undefined) delete process.env.COSPAN_HOME;
      else process.env.COSPAN_HOME = prevHome;
    }
  } finally {
    await mcp.close();
    rmTree(repo);
    rmTree(`${repo}-cfg`);
  }
});

test('Grok Build plugin manifests expose valid catalog source and cospan stdio MCP', () => {
  const pkgRoot = path.resolve(path.dirname(MCP_SERVER), '..', '..');
  const plugin = JSON.parse(
    fs.readFileSync(path.join(pkgRoot, '.grok-plugin', 'plugin.json'), 'utf8')
  );
  const market = JSON.parse(
    fs.readFileSync(path.join(pkgRoot, '.grok-plugin', 'marketplace.json'), 'utf8')
  );
  assert.equal(plugin.name, 'cospan');
  assert.equal(plugin.mcpServers?.cospan?.command, 'node');
  assert.deepEqual(plugin.mcpServers?.cospan?.args, ['${GROK_PLUGIN_ROOT}/src/mcp/cospan-mcp.mjs']);
  assert.equal(market.name, 'cospan');
  const entry = market.plugins?.[0];
  assert.equal(entry?.name, 'cospan');
  // Grok's MarketplaceRelativePath::parse strips leading `./` and rejects an empty relative path.
  assert.notEqual(typeof entry?.source, 'string');
  assert.deepEqual(entry?.source, {
    source: 'url',
    url: 'https://github.com/keli-wen/cospan.git',
  });
  assert.ok(fs.existsSync(path.join(pkgRoot, 'skills', 'agy', 'references', 'claude-models.md')));
  assert.ok(fs.existsSync(path.join(pkgRoot, 'skills', 'grok', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(pkgRoot, 'skills', 'grok', 'references', 'live-search.md')));
});
