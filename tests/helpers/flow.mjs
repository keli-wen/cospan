import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { COSPAN_BIN, ROOT_DIR, TESTS_DIR } from './paths.mjs';

export { ROOT_DIR };
export const BIN = COSPAN_BIN;
export const FAKE_FLOW_CLI = path.join(TESTS_DIR, 'fakes', 'fake-flow-cli.mjs');

export function makeTempGitRepo(prefix = 'cospan-flow-test-', readme = '# flow test repo\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), readme);
  spawnSync('git', ['add', 'README.md'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

export function runFlowCospan(args, { cwd, env = {}, input } = {}) {
  const cfgDir = `${cwd}-cospan-cfg`;
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      COSPAN_BIN: BIN,
      AGY_BIN: FAKE_FLOW_CLI,
      CODEX_BIN: FAKE_FLOW_CLI,
      COSPAN_HOME: cfgDir,
      COSPAN_CONFIG_DIR: cfgDir,
      ...env,
    },
  });
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' };
}
