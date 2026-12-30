import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cospanHomeDir,
  cospanHomeDirFor,
  workspaceTrajectoryDir,
} from '../../src/runtime/targets/config.mjs';
import { repoIndexFilePath } from '../../src/runtime/jobs/repo-family.mjs';
import {
  parseWslUncPath,
  toWslUncPath,
  wslDistroOf,
  wslFsPath,
  wslHomeDir,
  wslPathIdentity,
  wslStatePath,
  wslUserHomeDir,
} from '../../src/runtime/targets/wsl-path.mjs';

const DISTRO = 'Ubuntu-24.04';
const LINUX_ROOT = '/home/alex/codes/cospan';
const LINUX_HOME = '/home/alex';
const UNC_ROOT = `\\\\wsl.localhost\\${DISTRO}\\home\\alex\\codes\\cospan`;
const WSL_HOME = `\\\\wsl.localhost\\${DISTRO}\\home\\alex\\.cospan`;
const slugHash = (identity) => createHash('sha256').update(identity).digest('hex').slice(0, 16);

test('parseWslUncPath recognises both WSL shares and leaves native paths alone', () => {
  for (const input of [
    UNC_ROOT,
    `\\\\WSL.LOCALHOST\\${DISTRO}\\home\\alex\\codes\\cospan`,
    `//wsl.localhost/${DISTRO}/home/alex/codes/cospan`,
    `\\\\wsl$\\${DISTRO}\\home\\alex\\codes\\cospan`,
    `\\\\?\\UNC\\wsl.localhost\\${DISTRO}\\home\\alex\\codes\\cospan`,
    `\\\\wsl.localhost\\${DISTRO}\\home\\alex\\codes\\cospan\\`,
  ]) {
    assert.deepEqual(parseWslUncPath(input), { distro: DISTRO, linuxPath: LINUX_ROOT }, input);
  }
  assert.deepEqual(parseWslUncPath(`\\\\wsl.localhost\\${DISTRO}`), {
    distro: DISTRO,
    linuxPath: '/',
  });
  for (const input of [
    LINUX_ROOT,
    'C:\\codes\\cospan',
    '\\\\server\\share\\cospan',
    '',
    null,
    undefined,
  ]) {
    assert.equal(parseWslUncPath(input), null, String(input));
  }
});

test('WSL paths round-trip to a Linux identity and pick the distro home', () => {
  assert.equal(wslPathIdentity(UNC_ROOT), LINUX_ROOT);
  assert.equal(wslDistroOf(UNC_ROOT), DISTRO);
  assert.equal(toWslUncPath(DISTRO, LINUX_ROOT), UNC_ROOT);
  assert.equal(toWslUncPath(DISTRO, '/'), `\\\\wsl.localhost\\${DISTRO}`);
  assert.equal(wslUserHomeDir(LINUX_ROOT), LINUX_HOME);
  assert.equal(wslUserHomeDir('/root/codes/cospan'), '/root');
  assert.equal(wslUserHomeDir('/srv/cospan'), null);
  assert.equal(wslHomeDir(UNC_ROOT), WSL_HOME);
  assert.equal(
    wslHomeDir(`\\\\wsl.localhost\\${DISTRO}\\root\\codes\\cospan`),
    `\\\\wsl.localhost\\${DISTRO}\\root\\.cospan`
  );
  // A workspace outside /home and /root cannot identify a user home to read state from.
  assert.equal(wslHomeDir(`\\\\wsl.localhost\\${DISTRO}\\srv\\cospan`), null);
  assert.equal(wslHomeDir('C:\\codes\\cospan'), null);
});

test('a WSL workspace resolves to the same trajectory directory WSL-side cospan records', () => {
  // WSL-side cospan hashes the Linux path; the Windows host must derive the same directory
  // name while still reading it through the `\\wsl.localhost` share.
  assert.equal(
    workspaceTrajectoryDir(UNC_ROOT),
    path.join(WSL_HOME, 'trajectories', `cospan-${slugHash(LINUX_ROOT)}`)
  );
  assert.notEqual(
    workspaceTrajectoryDir(UNC_ROOT),
    path.join(WSL_HOME, 'trajectories', `cospan-${slugHash(UNC_ROOT)}`)
  );
});

test('cospanHomeDirFor follows the session roots unless COSPAN_HOME overrides it', () => {
  const ambient = cospanHomeDir();
  const previous = { home: process.env.COSPAN_HOME, config: process.env.COSPAN_CONFIG_DIR };
  try {
    delete process.env.COSPAN_HOME;
    delete process.env.COSPAN_CONFIG_DIR;
    assert.equal(cospanHomeDirFor(UNC_ROOT), WSL_HOME);
    assert.equal(cospanHomeDirFor([UNC_ROOT]), WSL_HOME);
    assert.equal(cospanHomeDirFor(['C:\\codes\\cospan', UNC_ROOT]), WSL_HOME);
    assert.equal(cospanHomeDirFor(['C:\\codes\\cospan']), ambient);

    const override = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-wsl-home-'));
    try {
      process.env.COSPAN_HOME = override;
      assert.equal(cospanHomeDirFor(UNC_ROOT), override);
    } finally {
      fs.rmSync(override, { recursive: true, force: true });
    }
  } finally {
    if (previous.home === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = previous.home;
    if (previous.config === undefined) delete process.env.COSPAN_CONFIG_DIR;
    else process.env.COSPAN_CONFIG_DIR = previous.config;
  }
});

test('repo-index lookups key on the Linux identity inside the WSL home', () => {
  const commonDir = `${UNC_ROOT}\\.git`;
  assert.equal(
    repoIndexFilePath(commonDir),
    path.join(WSL_HOME, 'repo-index', `${slugHash(`${LINUX_ROOT}/.git`)}.json`)
  );
  // Native repositories keep hashing the path exactly as before.
  assert.equal(
    repoIndexFilePath('/work/repo/.git'),
    path.join(cospanHomeDir(), 'repo-index', `${slugHash('/work/repo/.git')}.json`)
  );
});

test('recorded state paths map between the Linux and host views without crossing distros', () => {
  assert.equal(wslFsPath(LINUX_ROOT, DISTRO), UNC_ROOT);
  assert.equal(wslFsPath(`${LINUX_ROOT}/`, DISTRO), UNC_ROOT);
  assert.equal(wslFsPath(LINUX_ROOT, null), LINUX_ROOT);
  assert.equal(wslFsPath('C:\\codes\\cospan', DISTRO), 'C:\\codes\\cospan');
  assert.equal(wslFsPath(undefined, DISTRO), undefined);

  assert.equal(wslStatePath(UNC_ROOT, DISTRO), LINUX_ROOT);
  assert.equal(wslStatePath(UNC_ROOT, 'Debian'), UNC_ROOT);
  assert.equal(wslStatePath(UNC_ROOT, null), LINUX_ROOT);
  assert.equal(wslStatePath('/work/repo', DISTRO), '/work/repo');
});
