import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pack-'));
const env = {
  ...process.env,
  COSPAN_HOME: path.join(temp, 'home'),
  npm_config_cache: path.join(temp, 'cache'),
};

function run(command, args, cwd = temp) {
  return execFileSync(command, args, { cwd, env, encoding: 'utf8' }).trim();
}

try {
  const npm = process.env.npm_execpath;
  const dest = path.resolve(process.argv[2] || temp);
  const [pkg] = JSON.parse(
    run(
      process.execPath,
      [npm, 'pack', '--json', '--pack-destination', dest, '--offline'],
      process.cwd()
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
  console.log(`Verified ${pkg.id} (${pkg.size} bytes, ${pkg.entryCount} files)`);
  if (process.argv[2]) console.log(archive);
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
