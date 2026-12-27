import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTrajectoryJobs } from '../../src/runtime/jobs/store.mjs';
import { workspaceTrajectoryDir } from '../../src/runtime/targets/config.mjs';
import { makeTempGitRepo, rmFlowDir, ROOT_DIR, runFlowCospan } from '../helpers/flow.mjs';

function exerciseFlow(t, name, overrides = {}, env = {}) {
  const cwd = makeTempGitRepo();
  const home = cwd + '-cospan-cfg';
  t.after(() => {
    rmFlowDir(cwd);
    rmFlowDir(home);
  });
  const file = path.join(ROOT_DIR, '.cospan', 'flows', name, 'flow.mjs');
  const args = Object.entries(overrides).flatMap(([key, value]) => ['--param', key + '=' + value]);
  const result = runFlowCospan(
    ['flow', file, '--foreground', '--prompt', 'PASS_IMMEDIATELY', ...args],
    { cwd, env }
  );
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const dir = path.join(home, 'trajectories', path.basename(workspaceTrajectoryDir(cwd)));
  const jobs = loadTrajectoryJobs(dir, { strict: true });
  return {
    report: result.stdout,
    stage: (name) => jobs.find((job) => job.flow_stage === name),
  };
}

test('review reports the selected models and keeps both roles read-only', (t) => {
  const { report, stage } = exerciseFlow(t, 'review', {
    reviewer: 'codex/astra',
    simplifier: 'agy/helium',
  });
  assert.match(report, /codex\/astra/);
  assert.match(report, /agy\/helium/);
  assert.match(stage('review').model, /astra/);
  assert.match(stage('simplify').model, /helium/);
  assert.ok(stage('review').readonly && stage('simplify').readonly);
});

test('dev-backend preserves the environment fallback and default review assignments', (t) => {
  const { stage } = exerciseFlow(t, 'dev-backend', {}, { COSPAN_DEV_BACKEND_CODER: 'agy/helium' });
  assert.match(stage('scope').model, /neon/);
  assert.match(stage('dev').model, /helium/);
  assert.match(stage('simplify:eval0').model, /neon/);
  assert.match(stage('review:eval0').model, /sol/);
});

test('dev-misc honors explicit parameters through delivery ahead of environment settings', (t) => {
  const { stage } = exerciseFlow(
    t,
    'dev-misc',
    { coder: 'codex/astra', reviewer: 'agy/helium', simplifier: 'codex/sol' },
    { COSPAN_DEV_MISC_CODER: 'agy/neon' }
  );
  assert.match(stage('dev').model, /astra/);
  assert.match(stage('simplify:eval0').model, /sol/);
  assert.match(stage('review:eval0').model, /helium/);
  assert.equal(stage('deliver').conversation_id, stage('dev').conversation_id);
});
