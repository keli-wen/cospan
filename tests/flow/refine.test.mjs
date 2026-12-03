import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureGitBaseline, collectGitManifest } from '../../src/flow/git-delta.mjs';
import { listFlows, resolveFlowFile } from '../../src/flow/loader.mjs';
import { makeTempGitRepo, runFlowCospan } from '../helpers/flow.mjs';

test('collectGitManifest captures untracked files and diff --stat without raw diffs', () => {
  const repo = makeTempGitRepo('cospan-refine-test-');
  try {
    fs.writeFileSync(path.join(repo, 'unrelated-preexisting.txt'), 'leave me alone\n');
    const baseline = captureGitBaseline(repo);

    fs.writeFileSync(path.join(repo, 'README.md'), '# updated\nline 2\n');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'new-file.js'), 'export const x = 1;\n');

    const manifest = collectGitManifest(repo, baseline);
    assert.equal(manifest.baseHead, baseline.head);
    assert.ok(manifest.files.includes('README.md'), 'captures modified tracked file');
    assert.ok(manifest.files.includes('src/new-file.js'), 'captures newly created untracked file');
    assert.ok(!manifest.files.includes('unrelated-preexisting.txt'), 'ignores pre-existing dirty');
    assert.match(manifest.statusShort, /\?\? src\/new-file\.js/);
    assert.match(manifest.statusShort, /M README\.md/);
    assert.match(manifest.diffStat, /README\.md \|/);
    assert.doesNotMatch(manifest.diffStat, /export const x = 1/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('refine() Session -> Session chaining across evaluator, simplifier, and .continue()', () => {
  const repo = makeTempGitRepo();
  try {
    const flowDir = path.join(repo, '.cospan', 'flows');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'chain.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import { agent, refine } from 'cospan/flow';",
        '',
        "const coderAgent = agent('agy/gemini-4-hydrogen', { effort: 'high' });",
        "const codeReviewer = agent('codex/gpt-6.2-sol', { effort: 'high', readonly: true });",
        "const diffSimplifier = agent('agy/gemini-4-neon', { effort: 'high', readonly: true });",
        '',
        'export default async ({ prompt, trace }) => {',
        '  let coderSession = await coderAgent.run(prompt);',
        '  const originSessionId = coderSession.sessionId;',
        '  const originHead = coderSession.baseHead;',
        '',
        '  coderSession = await refine(coderSession, {',
        '    evaluator: codeReviewer,',
        "    criteria: 'TWO_FIX_CRITERIA Follow REVIEW.md.',",
        '    maxRounds: 2,',
        "    stage: 'review',",
        '  });',
        "  assert.equal(coderSession.kind, 'refine');",
        '  assert.equal(coderSession.passed, true);',
        "  assert.equal(coderSession.verdict, 'pass');",
        '  assert.equal(coderSession.rounds, 2);',
        '  assert.equal(coderSession.evaluations.length, 3);',
        '  assert.deepEqual(coderSession.evaluations.map((e) => e.round), [0, 1, 2]);',
        '  assert.equal(coderSession.sessionId, originSessionId);',
        '  assert.equal(coderSession.resumable, true);',
        '  assert.equal(coderSession.baseHead, originHead);',
        "  assert.equal(coderSession.touches('src/*.js'), true);",
        "  assert.equal(coderSession.target, 'agy');",
        '',
        '  coderSession = await refine(coderSession, {',
        '    evaluator: diffSimplifier,',
        "    criteria: 'SIMPLIFY_CRITERIA Follow simplify.md.',",
        '    maxRounds: 1,',
        "    stage: 'simplify',",
        '  });',
        '  assert.equal(coderSession.passed, true);',
        '  assert.equal(coderSession.rounds, 1);',
        '  assert.equal(coderSession.evaluations.length, 2);',
        '  assert.equal(coderSession.sessionId, originSessionId);',
        "  assert.equal(coderSession.target, 'agy');",
        '',
        "  const finalSession = await coderSession.continue('OPEN_PR_STEP');",
        '  assert.equal(finalSession.sessionId, originSessionId);',
        '  assert.match(finalSession.text, /Opened PR on session=.*resumed=true/);',
        "  assert.equal(trace.toJSON().steps.at(-1).stage, 'agent');",
        '  return finalSession;',
        '};',
      ].join('\n')
    );

    const res = runFlowCospan(['flow', 'chain', '--foreground', '--prompt', 'CODER_DEV_TASK'], {
      cwd: repo,
    });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /Opened PR on session=.*resumed=true/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(`${repo}-cospan-cfg`, { recursive: true, force: true });
  }
});

test('refine() maxRounds=0, consecutive default stage separation, non-code & JS evaluators', () => {
  const repo = makeTempGitRepo();
  try {
    const flowDir = path.join(repo, '.cospan', 'flows');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'modes.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        "import { agent, refine } from 'cospan/flow';",
        '',
        "const coder = agent('agy/gemini-4-hydrogen');",
        "const reviewer = agent('codex/gpt-6.2-sol', { readonly: true });",
        '',
        'export default async ({ cwd, trace }) => {',
        "  const immediate = await coder.run('CODER_DEV_TASK');",
        '  await assert.rejects(',
        "    () => refine(immediate, { evaluator: 'Follow REVIEW.md' }),",
        '    /not a string/',
        '  );',
        '  const zeroFix = await refine(immediate, {',
        "    evaluator: reviewer, criteria: 'TWO_FIX_CRITERIA', maxRounds: 0,",
        '  });',
        "  assert.equal(zeroFix.verdict, 'revise'); assert.equal(zeroFix.rounds, 0);",
        '  assert.equal(zeroFix.evaluations.length, 1);',
        '  const pass0 = await refine(immediate, {',
        "    evaluator: reviewer, criteria: 'PASS_IMMEDIATELY', maxRounds: 2,",
        '  });',
        '  assert.equal(pass0.passed, true); assert.equal(pass0.rounds, 0);',
        '  assert.equal(pass0.evaluations.length, 1); assert.equal(pass0.target, "agy");',
        '  const refineGroups = trace.toJSON().summary.groups.filter((g) => g.name === "refine");',
        '  assert.equal(refineGroups.length, 2, "two unlabeled refine() calls stay distinct");',
        '',
        '  const blocked0 = await refine(immediate, {',
        "    evaluator: reviewer, criteria: 'BLOCK_IMMEDIATELY', maxRounds: 2,",
        '  });',
        '  assert.equal(blocked0.passed, false); assert.equal(blocked0.blocked, true);',
        "  assert.equal(blocked0.verdict, 'blocked'); assert.equal(blocked0.rounds, 0);",
        '  assert.equal(blocked0.evaluations.length, 1);',
        '',
        '  const syncBlocked = await refine(immediate, {',
        "    evaluator: () => ({ verdict: 'blocked', summary: 'Policy gate' }), maxRounds: 2,",
        '  });',
        '  assert.equal(syncBlocked.passed, false); assert.equal(syncBlocked.blocked, true);',
        "  assert.equal(syncBlocked.verdict, 'blocked'); assert.equal(syncBlocked.rounds, 0);",
        "  assert.equal(syncBlocked.summary, 'Policy gate');",
        '',
        '  const capped = await refine(pass0, {',
        "    evaluator: reviewer, criteria: 'TWO_FIX_CRITERIA', maxRounds: 1,",
        '  });',
        '  assert.equal(capped.passed, false); assert.equal(capped.blocked, false);',
        "  assert.ok(capped.feedback.length > 0); assert.equal(capped.verdict, 'revise');",
        '  assert.equal(capped.rounds, 1);',
        '  assert.equal(capped.evaluations.length, 2);',
        '',
        '  const seenRounds = [];',
        '  const jsChecked = await refine(capped, {',
        '    maxRounds: 1,',
        "    stage: 'gate',",
        '    evaluator: async (_session, { round, stage }) => {',
        '      seenRounds.push(`${stage}:${round}`);',
        "      const ok = fs.existsSync(path.join(cwd, 'src', 'gate.txt'));",
        '      return ok',
        "        ? { pass: true, summary: 'Gate marker present' }",
        "        : { pass: false, feedback: 'ADD_GATE_MARKER' };",
        '    },',
        '  });',
        '  assert.equal(jsChecked.passed, true);',
        '  assert.equal(jsChecked.rounds, 1);',
        "  assert.deepEqual(seenRounds, ['gate:0', 'gate:1']);",
        '  assert.equal(jsChecked.evaluations[0].jobId, undefined);',
        '',
        "  const prose = await coder.run('PROSE_TASK');",
        '  const proseRefined = await refine(prose, {',
        '    evaluator: reviewer,',
        "    criteria: 'PROSE_CRITERIA',",
        '    maxRounds: 1,',
        '  });',
        '  assert.equal(proseRefined.passed, true);',
        '  assert.equal(proseRefined.rounds, 1);',
        '  assert.match(proseRefined.text, /Draft RFC v1/);',
        '  return proseRefined;',
        '};',
      ].join('\n')
    );

    const res = runFlowCospan(['flow', 'modes', '--foreground', '--prompt', 'run modes'], {
      cwd: repo,
    });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /\[Refine: PASS in 1 fix round\(s\) — Prose refined/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(`${repo}-cospan-cfg`, { recursive: true, force: true });
  }
});

test('loader.mjs imports external .md and .txt files from workspace, global, explicit', () => {
  const repo = makeTempGitRepo();
  const cfgDir = `${repo}-cospan-cfg`;
  const explicitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-explicit-flow-'));
  try {
    const wsPrompts = path.join(repo, '.cospan', 'flows', 'prompts');
    fs.mkdirSync(wsPrompts, { recursive: true });
    fs.writeFileSync(path.join(wsPrompts, 'review.md'), '# Review Checklist\nCheck nulls.\n');
    fs.writeFileSync(path.join(wsPrompts, 'note.txt'), 'Ship cleanly.');
    fs.writeFileSync(
      path.join(repo, '.cospan', 'flows', 'ws-md.mjs'),
      [
        "import reviewMd from './prompts/review.md';",
        "import noteTxt from './prompts/note.txt';",
        'export default async () => `WS:${reviewMd.trim()}|${noteTxt}`;',
      ].join('\n')
    );

    const globalFlowDir = path.join(cfgDir, 'flows');
    fs.mkdirSync(path.join(globalFlowDir, 'tpl'), { recursive: true });
    fs.writeFileSync(path.join(globalFlowDir, 'tpl', 'global.md'), 'GLOBAL_MD_OK');
    fs.writeFileSync(
      path.join(globalFlowDir, 'glob-md.mjs'),
      "import g from './tpl/global.md';\nexport default async () => `GLOB:${g}`;\n"
    );

    fs.mkdirSync(path.join(explicitDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(explicitDir, 'sub', 'exp.md'), 'EXPLICIT_MD_OK');
    const explicitFile = path.join(explicitDir, 'adhoc.mjs');
    fs.writeFileSync(
      explicitFile,
      "import e from './sub/exp.md';\nexport default async () => `EXP:${e}`;\n"
    );

    const wsRes = runFlowCospan(['flow', 'ws-md', '--foreground', '--prompt', 'go'], { cwd: repo });
    assert.equal(wsRes.code, 0, wsRes.stderr);
    assert.match(wsRes.stdout, /WS:# Review Checklist\nCheck nulls\.\|Ship cleanly\./);

    const globRes = runFlowCospan(['flow', 'glob-md', '--foreground', '--prompt', 'go'], {
      cwd: repo,
    });
    assert.equal(globRes.code, 0, globRes.stderr);
    assert.match(globRes.stdout, /GLOB:GLOBAL_MD_OK/);

    const expRes = runFlowCospan(['flow', explicitFile, '--foreground', '--prompt', 'go'], {
      cwd: repo,
    });
    assert.equal(expRes.code, 0, expRes.stderr);
    assert.match(expRes.stdout, /EXP:EXPLICIT_MD_OK/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(explicitDir, { recursive: true, force: true });
  }
});

test('folder-packaged flows: listFlows, precedence, explicit dir, and ./dev.md import', () => {
  const repo = makeTempGitRepo();
  const cfgDir = `${repo}-cospan-cfg`;
  const prevHome = process.env.COSPAN_HOME;
  try {
    const wsFlows = path.join(repo, '.cospan', 'flows');
    const wsPack = path.join(wsFlows, 'planar-dev');
    fs.mkdirSync(wsPack, { recursive: true });
    fs.writeFileSync(path.join(wsPack, 'dev.md'), 'PLANAR_DEV_PROMPT');
    fs.writeFileSync(
      path.join(wsPack, 'flow.mjs'),
      "import devPrompt from './dev.md';\n" +
        'export default async ({ prompt }) => `${devPrompt}:${prompt}`;\n'
    );
    fs.writeFileSync(path.join(wsFlows, 'planar-dev.mjs'), 'export default async () => "FLAT";\n');
    fs.mkdirSync(path.join(wsFlows, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(wsFlows, 'prompts', 'shared.md'), 'not a flow');

    const globalFlows = path.join(cfgDir, 'flows');
    fs.mkdirSync(path.join(globalFlows, 'planar-dev'), { recursive: true });
    fs.writeFileSync(
      path.join(globalFlows, 'planar-dev', 'flow.mjs'),
      'export default async () => "GLOBAL_PLANAR";\n'
    );
    fs.mkdirSync(path.join(globalFlows, 'global-pack'), { recursive: true });
    fs.writeFileSync(
      path.join(globalFlows, 'global-pack', 'flow.mjs'),
      'export default async () => "GLOBAL_ONLY";\n'
    );

    process.env.COSPAN_HOME = cfgDir;
    const discovered = listFlows(repo);
    assert.deepEqual(
      discovered.map((f) => `${f.scope}:${f.name}:${f.shadowed}`),
      ['workspace:planar-dev:false', 'global:global-pack:false', 'global:planar-dev:true']
    );
    assert.equal(discovered[0].path, path.join(wsPack, 'flow.mjs'));

    const named = resolveFlowFile('planar-dev', repo);
    assert.deepEqual(named, {
      name: 'planar-dev',
      filePath: path.join(wsPack, 'flow.mjs'),
      scope: 'workspace',
    });
    const explicitDir = resolveFlowFile('.cospan/flows/planar-dev', repo);
    assert.deepEqual(explicitDir, {
      name: 'planar-dev',
      filePath: path.join(wsPack, 'flow.mjs'),
      scope: 'explicit',
    });
    assert.throws(() => resolveFlowFile('.cospan/flows/prompts', repo), /missing flow\.mjs/);

    const namedRun = runFlowCospan(['flow', 'planar-dev', '--foreground', '--prompt', 'T1'], {
      cwd: repo,
    });
    assert.equal(namedRun.code, 0, namedRun.stderr);
    assert.match(namedRun.stdout, /PLANAR_DEV_PROMPT:T1/);
    const dirArgs = ['flow', '.cospan/flows/planar-dev', '--foreground', '--prompt', 'T2'];
    const dirRun = runFlowCospan(dirArgs, { cwd: repo });
    assert.equal(dirRun.code, 0, dirRun.stderr);
    assert.match(dirRun.stdout, /PLANAR_DEV_PROMPT:T2/);
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});
