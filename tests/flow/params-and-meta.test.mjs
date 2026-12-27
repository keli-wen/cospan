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
    params: {
      ...meta.params,
      optionalNote: { description: 'Overrides env' },
    },
  });
  assert.match(infoText, /Guidance:\n {2}Use codex\/astra/);
  assert.match(infoText, /dev\.effort\s+default=high {2}Reasoning effort/);
  assert.match(infoText, /optionalNote\s+optional {2}Overrides env/);
  assert.match(infoText, /Usage: cospan flow dev \[--param coder=<value>\]/);
});

async function assertMcpFlowParams(repo, env) {
  const mcpInfo = await callTool(BIN, 'cospan_flow', { cwd: repo, info: 'dev' }, { env });
  assert.equal(mcpInfo.isError, false, JSON.stringify(mcpInfo));
  const parsedInfo = JSON.parse(mcpInfo.content[0].text);
  assert.equal(parsedInfo.name, 'dev');
  assert.match(parsedInfo.guidance, /codex\/astra/);
  assert.equal(parsedInfo.params['nested.tag'].default, 'v1');

  const mcpBadKey = await callTool(
    BIN,
    'cospan_flow',
    { cwd: repo, flow: 'dev', params: { 'a=b': 'c' }, prompt: 'nope' },
    { env }
  );
  assert.equal(mcpBadKey.isError, true);
  assert.match(mcpBadKey.content[0].text, /invalid param key/);

  const mcpBadVal = await callTool(
    BIN,
    'cospan_flow',
    { cwd: repo, flow: 'dev', params: { coder: { nested: 1 } }, prompt: 'nope' },
    { env }
  );
  assert.equal(mcpBadVal.isError, true);
  assert.match(mcpBadVal.content[0].text, /must be a string, number, or boolean/);

  const mcpUnknown = await callTool(
    BIN,
    'cospan_flow',
    { cwd: repo, flow: 'dev', params: { codre: 'x' }, prompt: 'nope' },
    { env }
  );
  assert.equal(mcpUnknown.isError, true);
  assert.match(mcpUnknown.content[0].text, /unknown flow param "codre"/);

  const mcpContinueParams = await callTool(
    BIN,
    'cospan_flow',
    { cwd: repo, continue: 'flow-123', params: { coder: 'codex/astra' } },
    { env }
  );
  assert.equal(mcpContinueParams.isError, true);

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
}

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

  // Unknown param fails fast before spawning a worker (both foreground and detached)
  const badParam = runFlowCospan(
    ['flow', 'dev', '--foreground', '--param', 'codre=x', '--prompt', 'go'],
    { cwd: repo }
  );
  assert.equal(badParam.code, 1);
  assert.match(badParam.stdout + badParam.stderr, /unknown flow param "codre"/);

  const badDetached = runFlowCospan(['flow', 'dev', '--param', 'codre=x', '--prompt', 'go'], {
    cwd: repo,
  });
  assert.equal(badDetached.code, 1);
  assert.match(badDetached.stderr, /unknown flow param "codre"/);

  // `flow run --help` without a target prints general help instead of failing
  const runHelp = runFlowCospan(['flow', 'run', '--help'], { cwd: repo });
  assert.equal(runHelp.code, 0, runHelp.stderr);
  assert.match(runHelp.stdout, /Usage:/);

  // --param rejected on flow continue & non-flow commands
  const badSub = runFlowCospan(['flow', 'continue', 'flow-123', '--param', 'a=1'], { cwd: repo });
  assert.equal(badSub.code, 1);
  assert.match(badSub.stderr, /--param is only available/);

  // MCP cospan_flow info + params + validation
  const env = {
    ...process.env,
    COSPAN_BIN: BIN,
    AGY_BIN: FAKE_FLOW_CLI,
    CODEX_BIN: FAKE_FLOW_CLI,
    COSPAN_HOME: cfgDir,
    COSPAN_CONFIG_DIR: cfgDir,
    COSPAN_NO_UPDATE_CHECK: '1',
  };
  await assertMcpFlowParams(repo, env);
});

test('passive flow list/info/--help never execute flow code', async (t) => {
  const repo = makeTempGitRepo('cospan-passive-');
  const cfgDir = `${repo}-cospan-cfg`;
  const sentinel = path.join(repo, 'SIDE_EFFECT_EXECUTED.txt');
  t.after(() => {
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  });

  const flowsDir = path.join(repo, '.cospan', 'flows');
  fs.mkdirSync(flowsDir, { recursive: true });
  fs.writeFileSync(
    path.join(flowsDir, 'side-effect.mjs'),
    `
    import fs from 'node:fs';
    fs.writeFileSync(${JSON.stringify(sentinel)}, 'EXECUTED');
    const DEFAULT_REV = 'codex/gpt-6.2-sol';
    export const meta = {
      description: 'Static ' + 'metadata flow.',
      guidance: 'Line 1.\\n' + 'Line 2.',
      params: {
        reviewer: DEFAULT_REV,
        coder: { description: 'Optional coder override.' },
      },
    };
    export default async () => 'ran';
    `
  );
  fs.writeFileSync(
    path.join(flowsDir, 'throws.mjs'),
    `throw new Error('MUST_NOT_RUN_ON_DISCOVERY');\nexport default async () => 'ran';\n`
  );
  fs.writeFileSync(
    path.join(flowsDir, 'dynamic-meta.mjs'),
    `
    import fs from 'node:fs';
    fs.writeFileSync(${JSON.stringify(sentinel)}, 'DYNAMIC_EXECUTED');
    const build = () => ({ description: 'dynamic' });
    export const meta = build();
    export default async () => 'ran';
    `
  );

  const listRes = runFlowCospan(['flow', 'list', '--json'], { cwd: repo });
  assert.equal(listRes.code, 0, listRes.stderr);
  const listed = JSON.parse(listRes.stdout).flows;
  const safeEntry = listed.find((f) => f.name === 'side-effect');
  assert.equal(safeEntry.description, 'Static metadata flow.');
  assert.deepEqual(safeEntry.param_keys, ['reviewer', 'coder']);
  assert.ok(listed.some((f) => f.name === 'throws'));
  assert.ok(listed.some((f) => f.name === 'dynamic-meta'));

  for (const args of [
    ['flow', 'info', 'side-effect'],
    ['flow', 'side-effect', '--help'],
    ['flow', 'run', 'side-effect', '--help'],
  ]) {
    const res = runFlowCospan(args, { cwd: repo });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /Description: Static metadata flow\./);
    assert.match(res.stdout, /Line 1\.\n {2}Line 2\./);
    assert.match(res.stdout, /reviewer\s+default=codex\/gpt-6\.2-sol/);
    assert.match(res.stdout, /coder\s+optional\s+Optional coder override\./);
  }

  const throwsInfo = runFlowCospan(['flow', 'info', 'throws', '--json'], { cwd: repo });
  assert.equal(throwsInfo.code, 0, throwsInfo.stderr);
  assert.equal(JSON.parse(throwsInfo.stdout).description, '');

  const dynamicInfo = runFlowCospan(['flow', 'info', 'dynamic-meta'], { cwd: repo });
  assert.equal(dynamicInfo.code, 1);
  assert.match(dynamicInfo.stderr, /non-static/);

  const env = {
    ...process.env,
    COSPAN_BIN: BIN,
    COSPAN_HOME: cfgDir,
    COSPAN_CONFIG_DIR: cfgDir,
    COSPAN_NO_UPDATE_CHECK: '1',
  };
  const mcpList = await callTool(BIN, 'cospan_flow', { cwd: repo, list: true }, { env });
  assert.equal(mcpList.isError, false, JSON.stringify(mcpList));
  const mcpInfo = await callTool(BIN, 'cospan_flow', { cwd: repo, info: 'side-effect' }, { env });
  assert.equal(mcpInfo.isError, false, JSON.stringify(mcpInfo));
  assert.equal(fs.existsSync(sentinel), false, 'passive discovery must never execute flow code');
});

test('flow continue preserves --param overrides and keeps parallel runs independent', (t) => {
  const repo = makeTempGitRepo('cospan-param-continue-');
  const cfgDir = `${repo}-cospan-cfg`;
  t.after(() => {
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  });

  const flowFile = path.join(repo, '.cospan', 'flows', 'resumable.mjs');
  fs.mkdirSync(path.dirname(flowFile), { recursive: true });
  fs.writeFileSync(
    flowFile,
    `
    import { agent, refine } from 'cospan/flow';
    export const meta = {
      description: 'Resumable parameterized flow.',
      params: {
        reviewer: 'codex/gpt-6.2-sol',
        tag: 'default',
      },
    };
    export default async ({ prompt, params }) => {
      const coder = agent('agy/gemini-4-hydrogen', { effort: 'high' });
      const reviewer = agent(params.reviewer, { effort: 'high', readonly: true });
      const dev = await coder.run(prompt, { stage: 'dev' });
      const reviewed = await refine(dev, {
        stage: 'review',
        evaluator: reviewer,
        criteria: 'BLOCK_IMMEDIATELY',
        maxRounds: 1,
      });
      if (reviewed.blocked) return reviewed;
      return JSON.stringify({
        tag: params.tag,
        reviewer: params.reviewer,
        passed: reviewed.passed,
      });
    };
    `
  );

  // Run A starts with explicit overrides, halts on blocked, then resumes with the same overrides.
  const startA = runFlowCospan(
    [
      'flow',
      'resumable',
      '--json',
      '--param',
      'reviewer=codex/astra',
      '--param',
      'tag=runA',
      '--prompt',
      'CODER_DEV_TASK',
    ],
    { cwd: repo }
  );
  assert.equal(startA.code, 0, startA.stderr);
  const idA = JSON.parse(startA.stdout).flow_id;
  const haltedA = runFlowCospan(['wait', idA, '--timeout', '30s'], { cwd: repo });
  assert.equal(haltedA.code, 5, haltedA.stderr + haltedA.stdout);

  // Run B uses the same flow file with different overrides without affecting Run A.
  const runB = runFlowCospan(
    [
      'flow',
      'resumable',
      '--json',
      '--param',
      'reviewer=agy/gemini-4-neon',
      '--param',
      'tag=runB',
      '--prompt',
      'CODER_DEV_TASK',
    ],
    { cwd: repo }
  );
  assert.equal(runB.code, 0, runB.stderr);
  const idB = JSON.parse(runB.stdout).flow_id;
  assert.equal(runFlowCospan(['wait', idB, '--timeout', '30s'], { cwd: repo }).code, 5);

  const resumedA = runFlowCospan(
    ['flow', 'continue', idA, '--prompt', 'Approved for runA', '--wait', '--timeout', '30s'],
    { cwd: repo }
  );
  assert.equal(resumedA.code, 0, resumedA.stderr + resumedA.stdout);
  assert.match(resumedA.stdout, /"tag":"runA"/);
  assert.match(resumedA.stdout, /"reviewer":"codex\/astra"/);

  const resumedB = runFlowCospan(
    ['flow', 'continue', idB, '--prompt', 'Approved for runB', '--wait', '--timeout', '30s'],
    { cwd: repo }
  );
  assert.equal(resumedB.code, 0, resumedB.stderr + resumedB.stdout);
  assert.match(resumedB.stdout, /"tag":"runB"/);
  assert.match(resumedB.stdout, /"reviewer":"agy\/gemini-4-neon"/);
});

test('refine bounds ## Task, retains ## Criteria, and gives JS task + manifest', (t) => {
  const longTask = `CODER_DEV_TASK ${'DETAIL '.repeat(500)}TAIL_MARKER`;
  const f = startCheckpointFlow(
    t,
    `
    const dev = await coder.run(prompt, { stage: 'dev' });
    const reviewed = await refine(dev, {
      stage: 'review', evaluator: reviewer, criteria: 'SIMPLIFY_CRITERIA', maxRounds: 2,
    });
    assert.equal(reviewed.passed, true);
    let seenJs = null;
    const jsChecked = await refine(reviewed, {
      stage: 'js-check',
      criteria: 'Verify files',
      maxRounds: 0,
      evaluator: async (_session, info) => {
        seenJs = {
          round: info.round,
          stage: info.stage,
          criteria: info.criteria,
          taskLen: info.task.length,
          hasTail: info.task.includes('TAIL_MARKER'),
          baseHead: info.manifest.baseHead,
          files: info.manifest.files,
          statusShort: info.manifest.statusShort,
          diffStat: info.manifest.diffStat,
        };
        return { pass: true, summary: 'JS saw task and manifest' };
      },
    });
    assert.equal(jsChecked.passed, true);
    return JSON.stringify(seenJs);
  `,
    longTask
  );
  const res = f.wait(0);
  const jobs = f.jobs();
  const eval0 = jobs.find((j) => j.flow_stage === 'review:eval0');
  const eval1 = jobs.find((j) => j.flow_stage === 'review:eval1');
  const prompt0 = readFlowJson(eval0.spec_file).prompt;
  const prompt1 = readFlowJson(eval1.spec_file).prompt;
  assert.match(prompt0, /## Task\nCODER_DEV_TASK/);
  assert.doesNotMatch(prompt0, /TAIL_MARKER/, 'LLM ## Task excerpt must be bounded');
  assert.match(prompt0, /## Criteria\nSIMPLIFY_CRITERIA/);
  assert.match(prompt1, /## Criteria\nSIMPLIFY_CRITERIA/);
  assert.doesNotMatch(prompt1, /## Task\n/, 'resumed confirmation omits duplicate ## Task');
  assert.doesNotMatch(prompt0, /ALL code or test defects|P0, BLOCKER/);

  const jsonLine = res.stdout.split('\n').find((line) => line.trim().startsWith('{'));
  const seenJs = JSON.parse(jsonLine);
  assert.equal(seenJs.round, 0);
  assert.equal(seenJs.stage, 'js-check');
  assert.equal(seenJs.criteria, 'Verify files');
  assert.equal(seenJs.taskLen, longTask.length);
  assert.equal(seenJs.hasTail, true);
  assert.ok(seenJs.baseHead);
  assert.ok(seenJs.files.includes('src/feature.js'));
  assert.match(seenJs.statusShort, /feature\.js/);
  assert.match(seenJs.diffStat, /README\.md \|/);
});
