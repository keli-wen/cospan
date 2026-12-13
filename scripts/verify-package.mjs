import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FAKE_FILES, rmTree } from '../tests/helpers/windows.mjs';

const { version, files: includes } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pack-'));
const env = {
  ...process.env,
  COSPAN_HOME: path.join(temp, 'home'),
  COSPAN_CONFIG_DIR: path.join(temp, 'home'),
  COSPAN_AGY_PLUGINS_DIR: path.join(temp, 'plugins'),
  COSPAN_CODEX_MARKETPLACE_DIR: path.join(temp, 'market'),
  COSPAN_BIN: '',
  COSPAN_UPDATE_URL: '',
  COSPAN_NO_UPDATE_CHECK: '0',
  CI: 'true',
  npm_config_cache: path.join(temp, 'cache'),
};

for (const [id, fake] of Object.entries(FAKE_FILES)) {
  env[id.toUpperCase() + '_BIN'] = fake;
}

function stagePackage() {
  const stage = path.join(temp, 'stage');
  fs.mkdirSync(stage);
  for (const file of ['package.json', ...includes]) {
    fs.cpSync(file, path.join(stage, file), { recursive: true });
  }
  for (const name of ['README.md', 'README.zh-CN.md']) {
    const file = path.join(stage, name);
    const raw = 'https://raw.githubusercontent.com/keli-wen/cospan/v' + version + '/assets/';
    const body = fs.readFileSync(file, 'utf8').replace(/(src="|\]\()assets\//g, '$1' + raw);
    assert.ok(body.includes(raw + 'logo/cospan.svg'));
    fs.writeFileSync(file, body);
  }
  return stage;
}

function run(command, args, cwd = temp) {
  return execFileSync(command, args, { cwd, env, encoding: 'utf8' }).trim();
}

function verifyHostInstall(bin, cli) {
  const root = path.dirname(path.dirname(bin));
  const marker = path.join(root, 'skills', 'untouched');
  const client = path.join(root, 'dsh', 'client.js');
  fs.writeFileSync(marker, '');
  fs.appendFileSync(client, '\n// untouched');
  const paths = [root, ...fs.readdirSync(root, { recursive: true }).map((f) => path.join(root, f))];
  const modes = paths.map((file) => fs.statSync(file).mode & 0o777);
  const readonly = process.platform !== 'win32';
  try {
    if (readonly) paths.forEach((file, i) => fs.chmodSync(file, modes[i] & ~0o222));
    const result = JSON.parse(cli('install', '--no-codex-cli', '--json'));
    assert.deepEqual(
      result.results.map((r) => r.host),
      ['agy', 'codex']
    );
    assert.ok(fs.existsSync(marker));
    assert.ok(fs.readFileSync(client, 'utf8').endsWith('// untouched'));
    const market = path.join(env.COSPAN_CODEX_MARKETPLACE_DIR, 'plugins', 'cospan');
    const runtime = path.join(market, 'mcp', 'cospan-runtime.json');
    assert.equal(JSON.parse(fs.readFileSync(runtime, 'utf8')).cospanBin, fs.realpathSync(bin));
    assert.ok(fs.existsSync(path.join(env.COSPAN_AGY_PLUGINS_DIR, 'cospan', 'plugin.json')));
    assert.match(cli('ask', '--to', 'agy', '--prompt', 'npm-smoke'), /AGY_ASK_OK .*prompt_len=9/);
  } finally {
    if (readonly) paths.forEach((file, i) => fs.chmodSync(file, modes[i]));
  }
  const cache = path.join(temp, '_npx', 'hash', 'node_modules', 'cospan');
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
  const npm = process.env.npm_execpath;
  const dest = path.resolve(process.argv[2] || temp);
  const [pkg] = JSON.parse(
    run(
      process.execPath,
      [npm, 'pack', '--json', '--pack-destination', dest, '--offline'],
      stagePackage()
    )
  );
  assert.equal(pkg.id, `cospan@${version}`);
  const files = pkg.files.map(({ path: name }) => name);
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
  run(process.execPath, [
    npm,
    'install',
    '--offline',
    '--no-audit',
    '--no-fund',
    '--ignore-scripts',
    archive,
  ]);
  const bin = path.join(temp, 'node_modules', 'cospan', 'bin', 'cospan.mjs');
  const cli =
    process.platform === 'win32'
      ? (...args) => run(process.execPath, [bin, ...args])
      : (...args) => run(path.join(temp, 'node_modules', '.bin', 'cospan'), args);
  assert.equal(cli('--version'), `cospan ${version}`);
  fs.mkdirSync(env.COSPAN_HOME, { recursive: true });
  fs.writeFileSync(path.join(env.COSPAN_HOME, 'update-check.json'), '{"latestVersion":"99.0.0"}');
  const doctor = JSON.parse(cli('doctor', '--offline', '--json'));
  assert.equal(doctor.installation.source, 'npm');
  assert.equal(doctor.installation.bin, fs.realpathSync(bin));
  assert.equal(doctor.update.latest_version, null);
  fs.writeFileSync(
    path.join(env.COSPAN_HOME, 'update-check-npm.json'),
    '{"latestVersion":"98.0.0"}'
  );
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
  verifyHostInstall(bin, cli);
  console.log(`Verified ${pkg.id} (${pkg.size} bytes, ${pkg.entryCount} files)`);
  if (process.argv[2]) console.log(archive);
} finally {
  rmTree(temp);
}
