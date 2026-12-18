import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { workspaceTrajectoryDir } from '../../src/runtime/targets/config.mjs';
import { loadTrajectoryJobs } from '../../src/runtime/jobs/store.mjs';
import { COSPAN_BIN, FAKE_FILES, ROOT_DIR, TESTS_DIR } from './paths.mjs';
import { rmTree } from './windows.mjs';

export { ROOT_DIR, rmTree as rmFlowDir };
export { RM_OPTS } from './windows.mjs';
export const BIN = COSPAN_BIN;
export const FAKE_FLOW_CLI = path.join(TESTS_DIR, 'fakes', 'fake-flow-cli.mjs');

export function makeTempGitRepo(prefix = 'cospan-flow-test-', readme = '# flow test repo\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  spawnSync('git', ['init', '-q'], { cwd: dir, windowsHide: true });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, windowsHide: true });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir, windowsHide: true });
  fs.writeFileSync(path.join(dir, 'README.md'), readme);
  spawnSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true });
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir, windowsHide: true });
  return dir;
}

export function runFlowCospan(args, { cwd, env = {}, input } = {}) {
  const cfgDir = `${cwd}-cospan-cfg`;
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      COSPAN_BIN: BIN,
      AGY_BIN: FAKE_FLOW_CLI,
      CODEX_BIN: FAKE_FLOW_CLI,
      COSPAN_HOME: cfgDir,
      COSPAN_CONFIG_DIR: cfgDir,
      COSPAN_NO_UPDATE_CHECK: '1',
      ...env,
    },
  });
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Group continuation cases by behavior to stay within Windows CI’s per-file timeout.
export const readFlowJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function startCheckpointFlow(t, body) {
  const cwd = makeTempGitRepo();
  const home = cwd + '-cospan-cfg';
  const file = path.join(cwd, 'flow.mjs');
  fs.writeFileSync(
    file,
    `
    import { agent, refine, synthesize } from 'cospan/flow';
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    const coder = agent('agy');
    const reviewer = agent('codex', { readonly: true });
    export default async ({ prompt, flowId, trace }) => {
      ${body}
    };
  `
  );
  const env = {
    COSPAN_BIN: BIN,
    COSPAN_HOME: home,
    COSPAN_CONFIG_DIR: home,
    COSPAN_FLOW_ID: '',
    COSPAN_PARENT_JOB_ID: '',
    AGY_BIN: FAKE_FLOW_CLI,
    CODEX_BIN: FAKE_FLOW_CLI,
    CLAUDE_BIN: FAKE_FILES.claude,
    DSH_BIN: FAKE_FILES.dsh,
    GROK_BIN: FAKE_FILES.grok,
  };
  t.after(() => {
    rmTree(cwd);
    rmTree(home);
  });
  const run = (code, ...args) => {
    const r = runFlowCospan(args, { cwd, env });
    assert.equal(r.code, code, r.stderr + r.stdout);
    return r;
  };
  const launch = run(0, 'flow', file, '--restricted', '--json', '--prompt', 'CODER_DEV_TASK');
  const id = JSON.parse(launch.stdout).flow_id;
  const dir = path.join(home, 'trajectories', path.basename(workspaceTrajectoryDir(cwd)));
  const jobs = () => loadTrajectoryJobs(dir, { strict: true });
  const flow = () => jobs().find((j) => j.id === id);
  return {
    cwd,
    env,
    file,
    id,
    run,
    jobs,
    flow,
    wait: (code) => run(code, 'wait', id, '--timeout', '60s'),
    resume: (code, ...args) => run(code, 'flow', 'continue', id, ...args),
    checkpoint: () => readFlowJson(flow().spec_file.replace('.spec.json', '.checkpoint.json')),
    trace: () => JSON.parse(run(0, 'flow', 'trace', id, '--json').stdout),
  };
}
