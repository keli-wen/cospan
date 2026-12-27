import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInstall } from '../../src/hosts/install/installer.mjs';
import { normalizeHarnessEffort } from '../../src/runtime/harnesses/shared.mjs';
import { TARGET_CATALOG } from '../../src/runtime/targets/catalog.mjs';
import {
  checkAllInstalledContracts,
  checkTargetCliContract,
} from '../../src/runtime/targets/contract-check.mjs';
import {
  buildSpawnCommand,
  discoverAllTargets,
  loadTargets,
  resolveTarget,
  saveTargets,
} from '../../src/runtime/targets/registry.mjs';
import { ROOT_DIR } from '../helpers/paths.mjs';
import { FAKE_FILES, rmTree, runCospan, buildChildEnv } from '../helpers/windows.mjs';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-targets-'));
  t.after(() => rmTree(dir));
  return dir;
}

function writeFile(file, content = 'fake binary\n') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  if (process.platform !== 'win32') fs.chmodSync(file, 0o755);
  return file;
}

function withEnv(overrides, fn) {
  const before = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    before.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('target memory tolerates malformed JSON and failed atomic replacement', (t) => {
  const home = tempDir(t);
  const file = path.join(home, 'targets.json');
  withEnv({ COSPAN_HOME: home }, () => {
    assert.deepEqual(loadTargets(), {});
    for (const invalid of ['{broken', '{"targets":[]}', 'null', '{}']) {
      fs.writeFileSync(file, invalid);
      assert.equal(loadTargets(), null);
    }
    const targets = { codex: { binary: 'codex.exe' } };
    assert.equal(saveTargets(targets), file);
    assert.deepEqual(loadTargets(), targets);
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).updated_at);
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    assert.equal(loadTargets(), null);
    assert.equal(saveTargets(targets), null);
    assert.deepEqual(fs.readdirSync(home), ['targets.json']);
  });
});

test('env > explicit pin > first PATH match > standard CLI > desktop > remembered', (t) => {
  const home = tempDir(t);
  const first = writeFile(path.join(home, 'first', 'codex.cmd'));
  const second = writeFile(path.join(home, 'second', 'codex.exe'));
  const saved = writeFile(path.join(home, 'custom', 'codex.exe'));
  const cli = writeFile(path.join(home, '.local', 'bin', 'codex.exe'));
  const desktop = writeFile(path.join(home, 'Programs', 'Codex', 'bin', 'codex.exe'));
  const missing = path.join(home, 'missing.exe');
  const env = {
    USERPROFILE: home,
    LOCALAPPDATA: home,
    Path: [first, second].map((f) => path.dirname(f)).join(';'),
  };
  const check = (binary, selection) =>
    assert.deepEqual(resolveTarget('codex', { env, platform: 'win32' }), { binary, selection });
  withEnv({ COSPAN_HOME: home }, () => {
    saveTargets({ codex: { binary: saved, pinned: true } });
    env.CODEX_BIN = missing;
    check(missing, 'env');
    delete env.CODEX_BIN;
    check(saved, 'pinned');
    saveTargets({ codex: { binary: missing, pinned: true } });
    check(first, 'path');
    const previous = { codex: { binary: saved, version: '99.0.0' } };
    saveTargets(previous);
    check(first, 'path');
    env.Path = '';
    check(cli, 'fallback');
    fs.unlinkSync(cli);
    check(desktop, 'fallback');
    fs.unlinkSync(desktop);
    check(saved, 'remembered');
    fs.unlinkSync(saved);
    check(null, null);
    assert.deepEqual(loadTargets(), previous);
  });
});

test(
  'POSIX skips non-executables and does not probe or persist PATH matches',
  { skip: process.platform === 'win32' },
  (t) => {
    const home = tempDir(t);
    const blocked = writeFile(path.join(home, 'one', 'codex'));
    fs.chmodSync(blocked, 0o644);
    const binary = writeFile(
      path.join(home, 'two', 'codex'),
      "#!/bin/sh\n/usr/bin/touch '" + path.join(home, 'probed') + "'\n"
    );
    const env = { PATH: [path.dirname(blocked), path.dirname(binary)].join(':') };
    withEnv({ COSPAN_HOME: home }, () => {
      assert.deepEqual(resolveTarget('codex', { env }), { binary, selection: 'path' });
      assert.deepEqual(fs.readdirSync(home).sort(), ['one', 'two']);
    });
  }
);

test('Windows skips empty quoted directories and shell shims before a usable .cmd', (t) => {
  const home = tempDir(t);
  const bin = path.join(home, 'Program Files', 'bin');
  writeFile(path.join(home, 'codex.cmd'));
  writeFile(path.join(home, 'shell', 'codex'), '#!/bin/sh');
  writeFile(path.join(bin, 'codex'), '#!/bin/sh');
  const binary = writeFile(path.join(bin, 'codex.cmd'));
  const env = { path: '"";shell;  "' + bin + '"  ', UserProfile: home };
  const cwd = process.cwd();
  try {
    process.chdir(home);
    withEnv({ COSPAN_HOME: home }, () => {
      const resolve = () => resolveTarget('codex', { env, platform: 'win32' });
      assert.deepEqual(resolve(), { binary, selection: 'path' });
      env.codex_bin = 'override.exe';
      assert.deepEqual(resolve(), { binary: 'override.exe', selection: 'env' });
    });
  } finally {
    process.chdir(cwd);
  }
});

test('Windows shim unwrapping accepts %~dp0 without a trailing percent', (t) => {
  const home = tempDir(t);
  const script = writeFile(path.join(home, 'cli.js'));
  const shim = writeFile(path.join(home, 'codex.cmd'), '@node "%~dp0cli.js" %*\r\n');
  const launch = buildSpawnCommand(shim, ['--version'], 'win32');
  assert.equal(launch.cmd, process.execPath);
  assert.deepEqual(launch.args, [script, '--version']);
});

test('install remembers discoveries, preserves pins and drops removed unpinned binaries', (t) => {
  const home = tempDir(t);
  const missing = path.join(home, 'missing.exe');
  const env = {
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_AGY_PLUGINS_DIR: path.join(home, 'plugins'),
    AGY_BIN: FAKE_FILES.agy,
    CODEX_BIN: FAKE_FILES.codex,
    CLAUDE_BIN: FAKE_FILES.claude,
    GROK_BIN: FAKE_FILES.grok,
    DSH_BIN: FAKE_FILES.dsh,
  };
  withEnv(env, () => {
    const file = path.join(home, 'targets.json');
    const brokenPin = '{"targets":{"codex":{"pinned":true,}}}';
    fs.writeFileSync(file, brokenPin);
    assert.equal(runInstall({ host: 'agy' }).targetsPath, null);
    assert.equal(fs.readFileSync(file, 'utf8'), brokenPin);
    fs.unlinkSync(file);
    runInstall({ host: 'agy' });
    const targets = loadTargets();
    assert.equal(targets.agy.binary, FAKE_FILES.agy);
    assert.equal(Object.hasOwn(targets.agy, 'pinned'), false);
    targets.agy.pinned = true;
    targets.codex = { binary: missing, pinned: true };
    targets.grok = { binary: missing };
    const broken = writeFile(path.join(home, 'broken.mjs'), 'process.exit(1)');
    targets.claude = { binary: broken, version: '1.2.3' };
    saveTargets(targets);
    withEnv({ GROK_BIN: missing, DSH_BIN: missing, CLAUDE_BIN: broken }, () =>
      runInstall({ host: 'agy' })
    );
    const saved = loadTargets();
    assert.deepEqual(saved.agy, targets.agy);
    assert.deepEqual(saved.codex, targets.codex);
    assert.equal(saved.grok, undefined);
    assert.deepEqual(saved.dsh, targets.dsh);
    assert.equal(saved.claude.version, '1.2.3');
  });
  delete env.AGY_BIN;
  const result = runCospan(['doctor', '--offline'], {
    cwd: home,
    env: buildChildEnv(env, ['AGY_BIN']),
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /agy\s+.*\[pinned\]/);
  assert.match(result.stdout, /codex\s+.*\[env\]/);
});

test('unimplemented targets stay hidden and unsupported --effort fails explicitly', (t) => {
  const home = tempDir(t);
  const catalog = [
    ...TARGET_CATALOG.filter((spec) => spec.id === 'codex' || spec.id === 'agy'),
    {
      id: 'future',
      displayName: 'Future CLI',
      availability: 'unimplemented',
      support: 'best-effort',
      skill: 'shared',
      discovery: { envVar: 'FUTURE_BIN', binName: 'future' },
      contracts: [{ args: ['--help'], requiredFlags: ['--json'] }],
    },
  ];
  const env = {
    HOME: home,
    USERPROFILE: home,
    PATH: '',
    CODEX_BIN: FAKE_FILES.codex,
    AGY_BIN: path.join(home, 'missing-agy'),
    FUTURE_BIN: FAKE_FILES.codex,
  };
  withEnv({ COSPAN_HOME: home, COSPAN_CONFIG_DIR: home }, () => {
    assert.deepEqual(resolveTarget('future', { env, catalog }), {
      binary: null,
      selection: null,
    });
    const discovered = discoverAllTargets({ env, catalog });
    assert.equal(Object.hasOwn(discovered, 'future'), false);
    assert.equal(discovered.codex.installed, true);
    assert.equal(discovered.agy.installed, false);
    assert.equal(discovered.codex.support, 'core');
    assert.equal(discovered.codex.skill, 'dedicated');
    const contract = checkTargetCliContract('future', FAKE_FILES.codex, { catalog });
    assert.equal(contract.ok, false);
    assert.match(contract.error, /unknown target future/);
    const installedContracts = checkAllInstalledContracts(discovered, { catalog });
    assert.equal(installedContracts.allOk, true);
    assert.deepEqual(Object.keys(installedContracts.contracts), ['codex']);
  });

  assert.equal(normalizeHarnessEffort('', '', { targetId: 'synth' }), null);
  assert.equal(normalizeHarnessEffort('inherit', '', { targetId: 'synth' }), null);
  assert.throws(
    () => normalizeHarnessEffort('high', '', { targetId: 'synth' }),
    /--effort "high" is not supported for synth/
  );
});

const SYNTH_CLI_SOURCE = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) { process.stdout.write('synth 1.0.0-fake\\n'); process.exit(0); }
if (args.includes('--help')) {
  process.stdout.write('Usage: synth --json --readonly --restricted --model <id>\\n');
  process.exit(0);
}
const prompt = fs.readFileSync(0, 'utf8');
if (prompt.includes('SLOW_TIMEOUT')) {
  process.stdout.write(JSON.stringify({ type: 'session', session_id: 'synth-timeout-1' }) + '\\n');
  setTimeout(() => {}, 60000);
} else if (prompt.includes('PROVIDER_ZERO_ERR')) {
  process.stdout.write(
    JSON.stringify({ type: 'error', message: 'provider quota exceeded' }) + '\\n'
  );
  process.exit(0);
} else {
  process.stdout.write(
    JSON.stringify({
      type: 'final',
      session_id: 'synth-ephemeral-1',
      text: 'SYNTH_OK:' + prompt.trim(),
    }) + '\\n'
  );
}
`;

const SYNTH_ADAPTER_SOURCE = `import { createActivityTracker } from '../observation.mjs';
import {
  createSessionCapturer,
  replayForegroundNdjson,
  resolveHarnessModelAndEffort,
} from './shared.mjs';
import { createStreamOutcome } from './stream-outcome.mjs';

export const synthAdapter = {
  id: 'synth',
  resolveConfig({ kind = 'send', model, effort, config } = {}) {
    return resolveHarnessModelAndEffort({ targetId: 'synth', kind, model, effort, config });
  },
  buildInvocation({ kind = 'send', prompt, model, workspace, readonly, permissions }) {
    const args = ['--json', ...(model ? ['--model', model] : [])];
    if (kind === 'ask' || readonly) args.push('--readonly');
    if (permissions === 'restricted') args.push('--restricted');
    return { args, stdinText: prompt, cwd: workspace };
  },
  parseForegroundOutput(options) {
    return replayForegroundNdjson({ ...options, adapter: synthAdapter });
  },
  createStreamSession({ onConversation, onActivity } = {}) {
    const tracker = createActivityTracker(onActivity);
    const session = createSessionCapturer(onConversation);
    const outcome = createStreamOutcome({ target: 'synth', displayName: 'Synth', tracker });
    return {
      warn: tracker.warn,
      snapshot: tracker.snapshot,
      writeStderr: outcome.noteStderr,
      acceptEvent(event) {
        tracker.touch();
        session.capture(event?.session_id);
        if (event?.type === 'error') {
          outcome.markTerminalFailure(event.message);
          return true;
        }
        if (event?.type === 'final') {
          outcome.confirmCompletion({ reply: event.text, conversationId: session.id });
          return true;
        }
        return false;
      },
      finalize: outcome.finalize,
    };
  },
};
`;

const SYNTH_CATALOG_ENTRY = `  {
    id: 'synth',
    displayName: 'Synth CLI',
    availability: 'implemented',
    support: 'best-effort',
    skill: 'shared',
    discovery: {
      envVar: 'SYNTH_BIN',
      binName: 'synth',
      installHint: 'Install Synth CLI and verify with \`synth --version\`.',
    },
    config: { modelShortcuts: ['lite'], mappings: { lite: 'synth-lite' } },
    contracts: [
      { args: ['--help'], requiredFlags: ['--json', '--readonly', '--restricted', '--model'] },
    ],
    resume: { supported: false },
    docs: {
      title: 'Synth (\`synth\`)',
      aliases: ['Synthetic'],
      strengths: 'Synthetic additional harness for end-to-end verification.',
    },
  },
]);`;

function createSyntheticRepoFixture(root) {
  const pkg = path.join(root, 'pkg');
  const copyPaths = [
    'assets',
    'bin',
    'dsh/client-bridge.js',
    'package.json',
    'scripts',
    'src',
    'web',
  ];
  for (const rel of copyPaths) {
    fs.cpSync(path.join(ROOT_DIR, rel), path.join(pkg, rel), { recursive: true });
  }
  fs.writeFileSync(path.join(pkg, '.git'), 'gitdir: fake\n');
  fs.writeFileSync(path.join(pkg, 'src/runtime/harnesses/synth.mjs'), SYNTH_ADAPTER_SOURCE);
  const catalogPath = path.join(pkg, 'src/runtime/targets/catalog.mjs');
  const catalogSrc = fs.readFileSync(catalogPath, 'utf8');
  const nextCatalog = catalogSrc.replace('\n]);\n', `\n${SYNTH_CATALOG_ENTRY}\n`);
  assert.notEqual(nextCatalog, catalogSrc, 'expected catalog closing anchor');
  fs.writeFileSync(catalogPath, nextCatalog);
  const indexPath = path.join(pkg, 'src/runtime/harnesses/index.mjs');
  const indexSrc = fs.readFileSync(indexPath, 'utf8');
  const withAdapter = indexSrc.replace(
    /const ADAPTERS = \[([^\]]+)\];/,
    'const ADAPTERS = [$1, synthAdapter];'
  );
  assert.notEqual(withAdapter, indexSrc, 'expected harness adapter list anchor');
  fs.writeFileSync(indexPath, `import { synthAdapter } from './synth.mjs';\n${withAdapter}`);
  const synthBin = path.join(root, 'fake-synth.mjs');
  fs.writeFileSync(synthBin, SYNTH_CLI_SOURCE);
  return { pkg, synthBin };
}

function queryMcpServer(serverPath, env, calls) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const responses = new Map();
    let buf = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('copied MCP test timed out'));
    }, 15000);
    const send = (id, method, params) =>
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        responses.set(msg.id, msg.result);
        const next = calls(responses, send);
        if (next === 'done') {
          clearTimeout(timer);
          child.kill('SIGTERM');
          resolve(responses);
        }
      }
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    send(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0' },
    });
  });
}

async function assertCopiedMcpSynth(codexMarket, repo, env) {
  const copiedMcp = path.join(codexMarket, 'plugins/cospan/mcp/cospan-mcp.mjs');
  const rpcOut = await queryMcpServer(copiedMcp, env, (res, send) => {
    if (res.size === 1) send(2, 'tools/list', {});
    else if (res.size === 2) {
      send(3, 'tools/call', {
        name: 'cospan_send',
        arguments: { cwd: repo, to: 'synth', prompt: 'mcp-synth-check' },
      });
    } else if (res.size === 3) {
      const { job_id } = JSON.parse(res.get(3).content[0].text);
      send(4, 'tools/call', {
        name: 'cospan_wait',
        arguments: { cwd: repo, id: job_id, timeout: '10s' },
      });
    } else if (res.size === 4) return 'done';
  });
  assert.match(rpcOut.get(1).instructions, /`synth`/);
  const sendTool = rpcOut.get(2).tools.find((tool) => tool.name === 'cospan_send');
  assert.ok(sendTool.inputSchema.properties.to.enum.includes('synth'));
  assert.equal(rpcOut.get(3).isError, false);
  assert.equal(rpcOut.get(4).isError, false);
  assert.match(rpcOut.get(4).content[0].text, /exit_code=0 status=done/);
  assert.match(rpcOut.get(4).content[0].text, /SYNTH_OK:/);
}

test('synthetic additional target wires CLI, doctor, flow, delegate, and copied MCP', async (t) => {
  const root = tempDir(t);
  const { pkg, synthBin } = createSyntheticRepoFixture(root);
  const home = path.join(root, 'home');
  const repo = path.join(root, 'repo');
  const agyPlugins = path.join(root, 'agy-plugins');
  const codexMarket = path.join(root, 'codex-market');
  fs.mkdirSync(repo, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });

  const env = buildChildEnv({
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_AGY_PLUGINS_DIR: agyPlugins,
    COSPAN_CODEX_MARKETPLACE_DIR: codexMarket,
    COSPAN_NO_UPDATE_CHECK: '1',
    SYNTH_BIN: synthBin,
    AGY_BIN: FAKE_FILES.agy,
    CODEX_BIN: FAKE_FILES.codex,
    CLAUDE_BIN: FAKE_FILES.claude,
    DSH_BIN: FAKE_FILES.dsh,
    GROK_BIN: FAKE_FILES.grok,
  });
  const bin = path.join(pkg, 'bin/cospan.mjs');
  const cli = (args, cwd = repo) =>
    spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8', windowsHide: true });

  const sync = spawnSync(process.execPath, [path.join(pkg, 'scripts/sync-bundles.mjs')], {
    cwd: pkg,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(sync.status, 0, sync.stderr);
  assert.equal(fs.existsSync(path.join(pkg, 'skills/synth')), false);
  assert.ok(fs.existsSync(path.join(pkg, 'skills/delegate/SKILL.md')));
  assert.ok(fs.existsSync(path.join(pkg, 'skills/delegate/references/synth.md')));

  const help = cli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--to <agy\|codex\|claude\|dsh\|grok\|synth>/);

  const doc = cli(['doctor', '--check', '--offline', '--json']);
  assert.equal(doc.status, 0, doc.stderr);
  const docJson = JSON.parse(doc.stdout);
  assert.equal(docJson.targets.codex.installed, true);
  assert.equal(docJson.targets.synth.installed, true);
  assert.equal(docJson.targets.synth.support, 'best-effort');
  assert.equal(docJson.targets.synth.skill, 'shared');
  assert.equal(docJson.contracts.synth.ok, true);

  assert.match(cli(['ask', '--to', 'synth', '--prompt', 'hello']).stdout, /SYNTH_OK:hello/);
  // Resumable codex job followed by non-resumable synth job (emitting a session_id):
  // synth must not persist conversation_id, shadow --last, or enter attention on timeout.
  const codexOk = cli(['send', '--to', 'codex', '--wait', '--prompt', 'base-codex']);
  assert.equal(codexOk.status, 0, codexOk.stderr);
  const waitOk = cli(['send', '--to', 'synth', '--wait', '--model', 'lite', '--prompt', 'work']);
  assert.equal(waitOk.status, 0, waitOk.stderr);
  assert.match(waitOk.stdout, /SYNTH_OK:/);
  assert.doesNotMatch(waitOk.stdout, /session=synth-ephemeral-1/);
  const jobId = /# Job (synth-[^\s(]+)/.exec(waitOk.stdout)?.[1];
  assert.ok(jobId, `expected synth job header in:\n${waitOk.stdout}`);
  const noResume = cli(['continue', '--id', jobId, '--prompt', 'more']);
  assert.equal(noResume.status, 1);
  assert.match(noResume.stderr, /does not support session continuation/);
  const lastCont = cli(['continue', '--last', '--wait', '--prompt', 'follow-up-codex']);
  assert.equal(lastCont.status, 0, lastCont.stderr);
  assert.match(lastCont.stdout, /target=codex/);

  const timedOut = cli([
    'send',
    '--to',
    'synth',
    '--wait',
    '--timeout',
    '1s',
    '--prompt',
    'SLOW_TIMEOUT',
  ]);
  assert.equal(timedOut.status, 3, 'non-resumable timeout must exit 3 (error), not 5 (attention)');

  const zeroErr = cli(['send', '--to', 'synth', '--wait', '--prompt', 'PROVIDER_ZERO_ERR']);
  assert.equal(zeroErr.status, 3);
  assert.match(zeroErr.stdout, /provider quota exceeded/);

  const badEffort = cli(['send', '--to', 'synth', '--effort', 'high', '--prompt', 'hi']);
  assert.equal(badEffort.status, 1);
  assert.match(badEffort.stderr, /not supported for synth/);

  const flowFile = path.join(repo, 'synth-flow.mjs');
  const flowModuleUrl = pathToFileURL(path.join(pkg, 'src/runtime/flow/index.mjs')).href;
  fs.writeFileSync(
    flowFile,
    `import { agent } from ${JSON.stringify(flowModuleUrl)};\n` +
      `const worker = agent('synth/lite', { readonly: true });\n` +
      `export default async ({ prompt }) => {\n` +
      `  const s = await worker.run(prompt);\n` +
      `  return \`resumable=\${s.resumable} \${s.text}\`;\n` +
      `};\n`
  );
  const flowRun = cli(['flow', flowFile, '--wait', '--prompt', 'flow-check']);
  assert.equal(flowRun.status, 0, flowRun.stderr);
  assert.match(flowRun.stdout, /resumable=false SYNTH_OK:/);

  const inst = cli(['install', '--host', 'all', '--no-codex-cli', '--json'], pkg);
  assert.equal(inst.status, 0, inst.stderr);
  const instJson = JSON.parse(inst.stdout);
  assert.equal(instJson.discovered.synth.installed, true);
  assert.equal(instJson.discovered.synth.support, 'best-effort');
  assert.equal(instJson.discovered.synth.skill, 'shared');
  const agyOut = instJson.results.find((r) => r.host === 'agy');
  const codexOut = instJson.results.find((r) => r.host === 'codex');
  assert.ok(agyOut.skills.includes('cospan-delegate'));
  assert.equal(agyOut.skills.includes('cospan-synth'), false);
  assert.ok(codexOut.skills.includes('$cospan:delegate'));
  assert.equal(codexOut.skills.includes('$cospan:synth'), false);
  await assertCopiedMcpSynth(codexMarket, repo, env);
});
