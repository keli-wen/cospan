import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareSemver } from '../src/cli/update-check.mjs';
import { buildChildEnv, FAKE_FILES, rmTree } from '../tests/helpers/windows.mjs';

const { version, files } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (process.env.COSPAN_RELEASE_TAG !== undefined) {
  assert.equal(process.env.COSPAN_RELEASE_TAG, `v${version}`);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.ok(compareSemver(version, '0.2.4') >= 0, 'npm releases start at v0.2.4');
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pack-'));
const dest = path.resolve(process.argv[2] || temp);
const home = path.join(temp, 'home');
const root = path.join(temp, 'node_modules/cospan');
const env = buildChildEnv(
  {
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_AGY_PLUGINS_DIR: path.join(temp, 'plugins'),
    COSPAN_CODEX_MARKETPLACE_DIR: path.join(temp, 'market'),
    npm_config_cache: path.join(temp, 'cache'),
    CI: 'true',
  },
  ['COSPAN_BIN', 'COSPAN_UPDATE_URL', 'COSPAN_NO_UPDATE_CHECK']
);
for (const [id, fake] of Object.entries(FAKE_FILES)) env[`${id.toUpperCase()}_BIN`] = fake;

const run = (cmd, args, cwd = temp) =>
  execFileSync(cmd, args, { cwd, env, encoding: 'utf8' }).trim();
const npm = (args, cwd) =>
  run(process.execPath, [process.env.npm_execpath, '--offline', ...args], cwd);

function packageReadme() {
  const raw = `https://raw.githubusercontent.com/keli-wen/cospan/v${version}/assets/`;
  const repo = 'https://github.com/keli-wen/cospan';
  // Inline Markdown links/images and quoted HTML attributes in the repository README.
  const links = /(\]\(\s*|\b(?:href|src|srcset)\s*=\s*["'])([^\s"')]+)/gi;
  const body = fs
    .readFileSync('README.md', 'utf8')
    .replace(links, (match, prefix, url) => {
      if (/^(?:[a-z][\w+.-]*:|[/#?])/i.test(url)) return match;
      const relative = url.replace(/^\.\//, '');
      if (relative.startsWith('assets/')) return prefix + raw + relative.slice('assets/'.length);
      const [file] = relative.split(/[?#]/, 1);
      const view = file.endsWith('/') ? 'tree' : 'blob';
      return `${prefix}${repo}/${view}/v${version}/${relative}`;
    })
    .replace(
      /^> \[!(TIP|NOTE|IMPORTANT|WARNING|CAUTION)\][ \t]*$/gm,
      (_, kind) => `> **${kind[0]}${kind.slice(1).toLowerCase()}:**`
    )
    // npm renders the demo table without GitHub's inline video players.
    .replace(
      /(\|[ \t]*)(https:\/\/github\.com\/user-attachments\/assets\/[\da-f-]+)(?=[ \t]*\|)/g,
      '$1[▶ Watch demo]($2)'
    );
  for (const asset of [
    'logo/cospan.svg',
    'badges/npm-cospan.svg',
    'badges/cuj-automation.svg',
    'badges/ref-unhobbling-light.svg',
    'badges/ref-unhobbling-dark.svg',
    'cuj-carbon-sol.svg',
    'cuj-astra-carbon.svg',
    'cuj-flow-automation.svg',
    'cuj-cospan-flow.svg',
  ]) {
    assert.ok(body.includes(raw + asset), asset);
  }
  assert.doesNotMatch(body, /^> \[!(?:TIP|NOTE|IMPORTANT|WARNING|CAUTION)\]/m);
  const demos = body.match(
    /\[▶ Watch demo\]\(https:\/\/github\.com\/user-attachments\/assets\/[\da-f-]+\)/g
  );
  assert.equal(new Set(demos).size, 2, 'Expected distinct Intro and Flow video links');
  for (const [, , url] of body.matchAll(links)) assert.match(url, /^(?:https:\/\/|#)/);
  return body;
}

function pack() {
  // npm automatically includes README.* files, so pack only from the allowlisted stage.
  const stage = path.join(temp, 'stage');
  for (const file of ['package.json', ...files]) {
    const target = path.join(stage, file);
    if (file === 'README.md') fs.writeFileSync(target, packageReadme());
    else fs.cpSync(file, target, { recursive: true });
  }
  const [pkg] = JSON.parse(npm(['pack', '--json', '--pack-destination', dest], stage));
  assert.equal(pkg.id, `cospan@${version}`);
  const paths = pkg.files.map((f) => f.path);
  assert.ok(paths.includes('README.md'));
  assert.ok(!paths.includes('README.zh-CN.md'));
  assert.ok(!paths.some((p) => /^(tests|scripts|node_modules)\/|\.gif$/.test(p)));
  const required = [
    '.mcp.json',
    'src/mcp/cospan-mcp.mjs',
    'src/hosts/adapters/omp/index.mjs',
    'skills/flow/SKILL.md',
    'skills/delegate/SKILL.md',
    'skills/delegate/references/kiro.md',
    'src/runtime/harnesses/kiro.mjs',
    'skills/delegate/references/pi.md',
    'src/runtime/harnesses/pi.mjs',
    'dsh/client.js',
  ];
  for (const file of required) assert.ok(paths.includes(file), file);
  return path.join(dest, pkg.filename);
}

function verifyInstall() {
  const bin = fs.realpathSync(path.join(root, 'bin/cospan.mjs'));
  const windows = process.platform === 'win32';
  const cli = windows
    ? (...args) => run(process.execPath, [bin, ...args])
    : (...args) => run(path.join(temp, 'node_modules/.bin/cospan'), args);
  assert.equal(cli('--version'), `cospan ${version}`);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'update-check.json'), '{"latestVersion":"99.0.0"}');
  const doctor = JSON.parse(cli('doctor', '--offline', '--json'));
  assert.deepEqual(doctor.installation, { source: 'npm', version, bin });
  assert.equal(doctor.update.latest_version, null);
  fs.writeFileSync(path.join(home, 'update-check-npm.json'), '{"latestVersion":"98.0.0"}');
  assert.match(cli('doctor', '--offline'), /98\.0\.0[\s\S]*npm install -g cospan@latest/);

  env.COSPAN_NO_UPDATE_CHECK = '1';
  const marker = path.join(root, 'skills/untouched');
  const client = path.join(root, 'dsh/client.js');
  fs.writeFileSync(marker, '');
  fs.appendFileSync(client, '\n// untouched');
  try {
    if (!windows) run('chmod', ['-R', 'a-w', root]);
    const { results } = JSON.parse(cli('install', '--no-codex-cli', '--json'));
    assert.deepEqual(
      results.map((r) => r.host),
      ['agy', 'codex']
    );
    assert.ok(fs.existsSync(marker));
    assert.ok(fs.readFileSync(client, 'utf8').endsWith('// untouched'));
    const market = path.join(env.COSPAN_CODEX_MARKETPLACE_DIR, 'plugins/cospan/mcp');
    const config = JSON.parse(fs.readFileSync(path.join(market, 'cospan-runtime.json'), 'utf8'));
    assert.equal(config.cospanBin, bin);
    const agy = path.join(env.COSPAN_AGY_PLUGINS_DIR, 'cospan');
    assert.ok(fs.existsSync(path.join(agy, 'plugin.json')));
    assert.ok(fs.existsSync(path.join(agy, 'assets/icon.svg')));
    assert.match(cli('ask', '--to', 'agy', '--prompt', 'npm-smoke'), /AGY_ASK_OK .*prompt_len=9/);
  } finally {
    if (!windows) run('chmod', ['-R', 'u+w', root]);
  }
}

try {
  const archive = pack();
  fs.writeFileSync(path.join(temp, 'package.json'), '{}');
  npm(['install', '--no-audit', '--no-fund', '--ignore-scripts', archive]);
  const checkExports = `
    import { main } from 'cospan';
    import { agent, synthesize, orchestrate, refine } from 'cospan/flow';
    import { DEFAULT_UPDATE_URL } from 'cospan/src/cli/update-check.mjs';
    import assert from 'node:assert/strict';
    assert.equal(DEFAULT_UPDATE_URL, 'https://registry.npmjs.org/cospan/latest');
    for (const fn of [main, agent, synthesize, orchestrate, refine]) {
      assert.equal(typeof fn, 'function');
    }
  `;
  run(process.execPath, ['--input-type=module', '-e', checkExports]);
  verifyInstall();

  // Reuse the installed package under the temporary layout used by npx.
  const cache = path.join(temp, '_npx/hash/node_modules');
  fs.mkdirSync(cache, { recursive: true });
  fs.renameSync(root, path.join(cache, 'cospan'));
  env.COSPAN_HOME = env.COSPAN_CONFIG_DIR = path.join(temp, 'npx-home');
  const args = [path.join(cache, 'cospan/bin/cospan.mjs'), 'install', '--no-codex-cli'];
  const child = spawnSync(process.execPath, args, { cwd: temp, env, encoding: 'utf8' });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /npm install -g cospan@latest/);
  assert.ok(!fs.existsSync(env.COSPAN_HOME));
  console.log(`Verified cospan@${version} (${fs.statSync(archive).size} bytes)`);
  if (process.argv[2]) console.log(archive);
} finally {
  rmTree(temp);
}
