import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatFlowInfo,
  formatFlowListLine,
  normalizeFlowMeta,
  parseParamArgs,
  resolveFlowParams,
} from '../../src/runtime/flow/params.mjs';
import { callTool } from '../../src/mcp/tools.mjs';
import {
  BIN,
  FAKE_FLOW_CLI,
  makeTempGitRepo,
  readFlowJson,
  rmFlowDir,
  runFlowCospan,
  startCheckpointFlow,
} from '../helpers/flow.mjs';

test('normalizeFlowMeta, parseParamArgs, and resolveFlowParams validate and merge cleanly', () => {
  const meta = normalizeFlowMeta({
    description: '  Dev pipeline  ',
    guidance: '  Use codex/astra for cross-cutting work.  ',
    params: {
      coder: 'agy/helium',
      'dev.effort': { default: 'high', description: 'Reasoning effort' },
      retries: 2,
      token: { required: true },
    },
  });
  assert.equal(meta.description, 'Dev pipeline');
  assert.equal(meta.guidance, 'Use codex/astra for cross-cutting work.');
  assert.deepEqual(meta.params.coder, { default: 'agy/helium', description: '', required: false });
  assert.equal(meta.params['dev.effort'].description, 'Reasoning effort');
  assert.equal(meta.params.retries.default, '2');

  const overrides = parseParamArgs(['coder=codex/astra', 'token=a=b=c']);
  assert.deepEqual(overrides, { coder: 'codex/astra', token: 'a=b=c' });
  assert.throws(() => parseParamArgs(['missing-eq']), /expected "<key>=<value>"/);
  assert.throws(() => parseParamArgs(['bad key=1']), /invalid --param key/);
  assert.throws(() => parseParamArgs(['coder=a', 'coder=b']), /duplicate --param key/);

  const resolved = resolveFlowParams(meta, overrides);
  assert.equal(Object.isFrozen(resolved), true);
  assert.equal(resolved.coder, 'codex/astra');
  assert.equal(resolved['dev.effort'], 'high');
  assert.equal(resolved.retries, '2');
  assert.equal(resolved.token, 'a=b=c');

  assert.throws(() => resolveFlowParams(meta, { token: 'ok', typo: '1' }), /unknown flow param/);
  assert.throws(() => resolveFlowParams(meta, {}), /missing required flow param "token"/);

  const undeclared = resolveFlowParams(null, { 'nested.x': '42' });
  assert.equal(undeclared['nested.x'], '42');

  assert.match(
    formatFlowListLine({ name: 'dev', scope: 'workspace', description: 'Dev flow' }),
    /— Dev flow/
  );
  const infoText = formatFlowInfo({
    name: 'dev',
    scope: 'workspace',
    path: '/tmp/dev/flow.mjs',
    ...meta,
  });
  assert.match(infoText, /Guidance:\n {2}Use codex\/astra/);
  assert.match(infoText, /dev\.effort {2}default=high {2}Reasoning effort/);
  assert.match(infoText, /Usage: cospan flow dev \[--param coder=<value>\]/);
});

test('CLI flow list/info/--help, --param, and MCP info/params work end-to-end', async (t) => {
  const repo = makeTempGitRepo('cospan-params-');
  const cfgDir = `${repo}-cospan-cfg`;
  t.after(() => {
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  });

  const devDir = path.join(repo, '.cospan', 'flows', 'dev');
  const legacyDir = path.join(repo, '.cospan', 'flows', 'legacy');
  fs.mkdirSync(devDir, { recursive: true });
  fs.mkdirSync(legacyDir, { recursive: true });

  fs.writeFileSync(
    path.join(devDir, 'flow.mjs'),
    `
    export const meta = {
      description: 'Unified dev pipeline.',
      guidance: 'Default coder=agy/helium for scoped work; codex/astra for complex work.',
      params: {
        coder: 'agy/helium',
        'nested.tag': 'v1',
      },
    };
    export default async ({ prompt, params }) =>
      JSON.stringify({ prompt, params, frozen: Object.isFrozen(params) });
    `
  );
  fs.writeFileSync(
    path.join(legacyDir, 'flow.mjs'),
    `export default async ({ prompt }) => 'legacy:' + prompt;\n`
  );

  // L0: flow list shows concise description without dumping param clutter
  const listRes = runFlowCospan(['flow', 'list'], { cwd: repo });
  assert.equal(listRes.code, 0, listRes.stderr);
  assert.match(listRes.stdout, /dev \[workspace\] — Unified dev pipeline\./);
  assert.doesNotMatch(listRes.stdout, /nested\.tag/);
  assert.match(listRes.stdout, /legacy \[workspace\] -> /);

  // L1: flow info & flow <name> --help reveal guidance and declared params
  for (const args of [
    ['flow', 'info', 'dev'],
    ['flow', 'dev', '--help'],
  ]) {
    const infoRes = runFlowCospan(args, { cwd: repo });
    assert.equal(infoRes.code, 0, infoRes.stderr);
    assert.match(infoRes.stdout, /Guidance:/);
    assert.match(infoRes.stdout, /codex\/astra/);
    assert.match(infoRes.stdout, /nested\.tag\s+default=v1/);
  }

  // Repeatable --param overrides + dotted namespace key + value containing '='
  const runRes = runFlowCospan(
    [
      'flow',
      'dev',
      '--foreground',
      '--param',
      'coder=codex/astra',
      '--param=nested.tag=a=b',
      '--prompt',
      'ship it',
    ],
    { cwd: repo }
  );
  assert.equal(runRes.code, 0, runRes.stderr + runRes.stdout);
  const jsonLine = runRes.stdout.split('\n').find((line) => line.trim().startsWith('{'));
  const payload = JSON.parse(jsonLine);
  assert.deepEqual(payload, {
    prompt: 'ship it',
    params: { coder: 'codex/astra', 'nested.tag': 'a=b' },
    frozen: true,
  });

  // Unknown param fails cleanly with typo hint
  const badParam = runFlowCospan(
    ['flow', 'dev', '--foreground', '--param', 'codre=x', '--prompt', 'go'],
    { cwd: repo }
  );
  assert.equal(badParam.code, 3);
  assert.match(badParam.stdout + badParam.stderr, /unknown flow param "codre"/);

  // --param rejected on flow continue & non-flow commands
  const badSub = runFlowCospan(['flow', 'continue', 'flow-123', '--param', 'a=1'], { cwd: repo });
  assert.equal(badSub.code, 1);
  assert.match(badSub.stderr, /--param is only available/);

  // MCP cospan_flow info + params
  const env = {
    ...process.env,
    COSPAN_BIN: BIN,
    AGY_BIN: FAKE_FLOW_CLI,
    CODEX_BIN: FAKE_FLOW_CLI,
    COSPAN_HOME: cfgDir,
    COSPAN_CONFIG_DIR: cfgDir,
    COSPAN_NO_UPDATE_CHECK: '1',
  };
  const mcpInfo = await callTool(BIN, 'cospan_flow', { cwd: repo, info: 'dev' }, { env });
  assert.equal(mcpInfo.isError, false, JSON.stringify(mcpInfo));
  const parsedInfo = JSON.parse(mcpInfo.content[0].text);
  assert.equal(parsedInfo.name, 'dev');
  assert.match(parsedInfo.guidance, /codex\/astra/);
  assert.equal(parsedInfo.params['nested.tag'].default, 'v1');

  const mcpRun = await callTool(
    BIN,
    'cospan_flow',
    { cwd: repo, flow: 'dev', params: { coder: 'codex/astra' }, prompt: 'via mcp' },
    { env }
  );
  assert.equal(mcpRun.isError, false, JSON.stringify(mcpRun));
  const flowId = JSON.parse(mcpRun.content[0].text).flow_id;
  const waitRes = runFlowCospan(['wait', flowId, '--timeout', '30s'], { cwd: repo, env });
  assert.equal(waitRes.code, 0, waitRes.stderr + waitRes.stdout);
  assert.match(waitRes.stdout, /"coder":"codex\/astra"/);
});

test('refine passes compact ## Task and keeps ## Criteria on confirm rounds', (t) => {
  const f = startCheckpointFlow(
    t,
    `
    const dev = await coder.run(prompt, { stage: 'dev' });
    const reviewed = await refine(dev, {
      stage: 'review', evaluator: reviewer, criteria: 'SIMPLIFY_CRITERIA', maxRounds: 2,
    });
    assert.equal(reviewed.passed, true);
    return reviewed.continue('OPEN_PR_STEP', { stage: 'deliver' });
  `
  );
  f.wait(0);
  const jobs = f.jobs();
  const eval0 = jobs.find((j) => j.flow_stage === 'review:eval0');
  const eval1 = jobs.find((j) => j.flow_stage === 'review:eval1');
  const prompt0 = readFlowJson(eval0.spec_file).prompt;
  const prompt1 = readFlowJson(eval1.spec_file).prompt;
  assert.match(prompt0, /## Task\nCODER_DEV_TASK/);
  assert.match(prompt0, /## Criteria\nSIMPLIFY_CRITERIA/);
  assert.match(prompt1, /## Criteria\nSIMPLIFY_CRITERIA/);
  assert.doesNotMatch(prompt0, /ALL code or test defects|P0, BLOCKER/);
});
