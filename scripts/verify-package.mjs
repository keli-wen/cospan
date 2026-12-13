import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { compareSemver } from '../src/cli/update-check.mjs';
import { FAKE_FILES, rmTree } from '../tests/helpers/windows.mjs';

const { version, files: includes } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (process.env.COSPAN_RELEASE_TAG !== undefined) {
  assert.equal(process.env.COSPAN_RELEASE_TAG, `v${version}`);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.ok(compareSemver(version, '0.2.4') >= 0, 'npm releases start at v0.2.4');
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pack-'));
const homeDir = path.join(temp, 'home');
const env = {
  ...process.env,
  COSPAN_HOME: homeDir,
  COSPAN_CONFIG_DIR: homeDir,
  COSPAN_AGY_PLUGINS_DIR: path.join(temp, 'plugins'),
  COSPAN_CODEX_MARKETPLACE_DIR: path.join(temp, 'market'),
  COSPAN_BIN: '',
  COSPAN_UPDATE_URL: '',
  COSPAN_NO_UPDATE_CHECK: '0',
  CI: 'true',
  npm_config_cache: path.join(temp, 'cache'),
};
for (const [id, fake] of Object.entries(FAKE_FILES)) env[`${id.toUpperCase()}_BIN`] = fake;

const run = (command, args, cwd = temp) =>
  execFileSync(command, args, { cwd, env, encoding: 'utf8' }).trim();
const npm = (args, cwd = temp) => run(process.execPath, [process.env.npm_execpath, ...args], cwd);

function stagePackage() {
  const stage = path.join(temp, 'stage');
  for (const file of ['package.json', ...includes]) {
    fs.cpSync(file, path.join(stage, file), { recursive: true });
  }
  const raw = `https://raw.githubusercontent.com/keli-wen/cospan/v${version}/assets/`;
  for (const name of ['README.md', 'README.zh-CN.md']) {
    const file = path.join(stage, name);
    const body = fs.readFileSync(file, 'utf8').replace(/(src="|\]\()assets\//g, `$1${raw}`);
    assert.ok(body.includes(`${raw}logo/cospan.svg`));
    fs.writeFileSync(file, body);
  }
  return stage;
}

function verifyHostInstall(root, realBin, cli) {
  const marker = path.join(root, 'skills', 'untouched');
  const client = path.join(root, 'dsh', 'client.js');
  fs.writeFileSync(marker, '');
  fs.appendFileSync(client, '\n// untouched');
  const locked =
    process.platform === 'win32'
      ? []
      : [root, ...fs.readdirSync(root, { recursive: true }).map((f) => path.join(root, f))].map(
          (f) => [f, fs.statSync(f).mode & 0o777]
        );
  try {
    for (const [f, mode] of locked) fs.chmodSync(f, mode & ~0o222);
    const installed = JSON.parse(cli('install', '--no-codex-cli', '--json'));
    assert.deepEqual(
      installed.results.map((r) => r.host),
      ['agy', 'codex']
    );
    assert.ok(fs.existsSync(marker));
    assert.ok(fs.readFileSync(client, 'utf8').endsWith('// untouched'));
    const runtime = path.join(env.COSPAN_CODEX_MARKETPLACE_DIR, 'plugins/cospan/mcp');
    const cfg = JSON.parse(fs.readFileSync(path.join(runtime, 'cospan-runtime.json'), 'utf8'));
    assert.equal(cfg.cospanBin, realBin);
    assert.ok(fs.existsSync(path.join(env.COSPAN_AGY_PLUGINS_DIR, 'cospan/plugin.json')));
    assert.match(cli('ask', '--to', 'agy', '--prompt', 'npm-smoke'), /AGY_ASK_OK .*prompt_len=9/);
  } finally {
    for (const [f, mode] of locked) fs.chmodSync(f, mode);
  }
  const cache = path.join(temp, '_npx/hash/node_modules/cospan');
  fs.cpSync(root, cache, { recursive: true });
  const home = path.join(temp, 'npx-home');
  const child = spawnSync(
    process.execPath,
    [path.join(cache, 'bin/cospan.mjs'), 'install', '--no-codex-cli'],
    { cwd: temp, encoding: 'utf8', env: { ...env, COSPAN_HOME: home, COSPAN_CONFIG_DIR: home } }
  );
  assert.equal(child.status, 1);
  assert.match(child.stderr, /npm install -g cospan@latest/);
  assert.ok(!fs.existsSync(home));
}

try {
  const dest = path.resolve(process.argv[2] || temp);
  const [pkg] = JSON.parse(
    npm(['pack', '--json', '--pack-destination', dest, '--offline'], stagePackage())
  );
  assert.equal(pkg.id, `cospan@${version}`);
  const files = pkg.files.map((f) => f.path);
  for (const required of [
    '.mcp.json',
    'src/mcp/cospan-mcp.mjs',
    'skills/flow/SKILL.md',
    'dsh/client.js',
    'assets/icon.svg',
  ]) {
    assert.ok(files.includes(required), required);
  }
  assert.ok(!files.some((name) => /^(tests|scripts|node_modules)\/|\.gif$/.test(name)));

  const archive = path.join(dest, pkg.filename);
  fs.writeFileSync(path.join(temp, 'package.json'), '{}');
  npm(['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', archive]);
  const root = path.join(temp, 'node_modules/cospan');
  const bin = path.join(root, 'bin/cospan.mjs');
  const realBin = fs.realpathSync(bin);
  const cli =
    process.platform === 'win32'
      ? (...args) => run(process.execPath, [bin, ...args])
      : (...args) => run(path.join(temp, 'node_modules/.bin/cospan'), args);

  assert.equal(cli('--version'), `cospan ${version}`);
  fs.mkdirSync(homeDir, { recursive: true });
  fs.writeFileSync(path.join(homeDir, 'update-check.json'), '{"latestVersion":"99.0.0"}');
  const doctor = JSON.parse(cli('doctor', '--offline', '--json'));
  assert.equal(doctor.installation.source, 'npm');
  assert.equal(doctor.installation.bin, realBin);
  assert.equal(doctor.update.latest_version, null);
  fs.writeFileSync(path.join(homeDir, 'update-check-npm.json'), '{"latestVersion":"98.0.0"}');
  assert.match(cli('doctor', '--offline'), /98\.0\.0[\s\S]*npm install -g cospan@latest/);

  run(process.execPath, [
    '--input-type=module',
    '-e',
    `
    import { main } from 'cospan';
    import { agent, synthesize, orchestrate, refine } from 'cospan/flow';
    import { DEFAULT_UPDATE_URL } from 'cospan/src/cli/update-check.mjs';
    import assert from 'node:assert/strict';
    assert.equal(DEFAULT_UPDATE_URL, 'https://registry.npmjs.org/cospan/latest');
    for (const fn of [main, agent, synthesize, orchestrate, refine]) {
      assert.equal(typeof fn, 'function');
    }
  `,
  ]);
  env.COSPAN_NO_UPDATE_CHECK = '1';
  verifyHostInstall(root, realBin, cli);
  console.log(`Verified ${pkg.id} (${pkg.size} bytes, ${pkg.entryCount} files)`);
  if (process.argv[2]) console.log(archive);
} finally {
  rmTree(temp);
}
