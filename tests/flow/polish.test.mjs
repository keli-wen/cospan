import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { settle, withBoardDom } from '../helpers/board-dom.mjs';
import { parseValidSendTimeout } from '../../src/runtime/jobs/contract.mjs';
import {
  captureGitBaseline,
  collectGitDelta,
  collectGitManifest,
} from '../../src/runtime/flow/git-delta.mjs';
import { agent } from '../../src/runtime/flow/primitives.mjs';
import {
  renderAgyFlowSkill,
  renderCodexFlowSkill,
} from '../../src/hosts/install/flow-skill-template.mjs';
import { createFlowTrace, saveFlowTrace, summarizeTrace } from '../../src/runtime/flow/trace.mjs';
import { diagnosticPacket, readTerminalObservation } from '../../src/runtime/jobs/diagnostics.mjs';
import { runCliAsync } from '../../src/mcp/exec.mjs';
import { callTool } from '../../src/mcp/tools.mjs';
import { BIN, FAKE_FLOW_CLI, makeTempGitRepo, rmFlowDir, runFlowCospan } from '../helpers/flow.mjs';

test('git-delta handles subdir cwd, spaces/Unicode paths, and ignores pre-existing dirty', () => {
  const repo = makeTempGitRepo('cospan-gitdelta-');
  try {
    const subDir = path.join(repo, 'packages', 'app');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(repo, 'untouched-dirty.txt'), 'stay\n');

    const baseline = captureGitBaseline(subDir);

    fs.writeFileSync(path.join(repo, 'README.md'), '# edited by agent\n');
    fs.writeFileSync(path.join(subDir, 'my 中文 file.txt'), 'hello\n');

    const delta = collectGitDelta(subDir, baseline);
    assert.ok(delta.files.includes('README.md'), 'modified tracked file detected');
    assert.ok(
      delta.files.includes('packages/app/my 中文 file.txt'),
      'unquoted -z path with spaces & CJK detected'
    );
    assert.ok(!delta.files.includes('untouched-dirty.txt'), 'untouched pre-existing ignored');
    assert.match(delta.diff, /\+# edited by agent/, 'subdir cwd still produces non-empty diff');

    const manifest = collectGitManifest(subDir, baseline);
    assert.match(manifest.diffStat, /README\.md \|/);
  } finally {
    rmFlowDir(repo);
  }
});

test('diagnostics & restart handle blocked flow jobs accurately without restart <flow-id>', () => {
  const repo = makeTempGitRepo('cospan-diag-flow-');
  try {
    const flowFile = path.join(repo, 'blocked-diag.mjs');
    fs.writeFileSync(
      flowFile,
      [
        "import { agent, refine } from 'cospan/flow';",
        "const a = agent('agy/gemini-4-hydrogen');",
        'export default async ({ prompt }) => {',
        '  const s = await a.run(prompt);',
        '  return refine(s, { evaluator: () => ({ verdict: "blocked", summary: "Need token" }) });',
        '};',
      ].join('\n')
    );
    const start = runFlowCospan(['flow', flowFile, '--json', '--prompt', 'go'], { cwd: repo });
    assert.equal(start.code, 0, start.stderr);
    const { flow_id: flowId } = JSON.parse(start.stdout);

    const waitRes = runFlowCospan(['wait', flowId, '--timeout', '45s'], { cwd: repo });
    assert.equal(waitRes.code, 5);

    const obs = runFlowCospan(['observe', flowId], { cwd: repo });
    assert.equal(obs.code, 5);
    const parsed = JSON.parse(obs.stdout);
    assert.equal(parsed.reason, 'blocked');
    assert.doesNotMatch(parsed.summary, /Timeout with a resumable/);
    assert.match(parsed.summary, /blocker/i);
    assert.equal(parsed.recovery.continue, `cospan flow continue ${flowId} --prompt "..."`);
    assert.equal(parsed.recovery.restart, null);
    assert.match(parsed.recovery.rerun, /cospan flow .*blocked-diag\.mjs/);

    const restartRes = runFlowCospan(['restart', flowId], { cwd: repo });
    assert.notEqual(restartRes.code, 0);
    assert.match(restartRes.stderr, /cannot `restart` flow job/);
    assert.match(restartRes.stderr, new RegExp(`cospan flow continue ${flowId}`));

    const timedOutPacket = diagnosticPacket({
      id: 'flow-timeout-1',
      target: 'flow',
      model: 'demo',
      status: 'error',
      reason: 'hard_timeout',
      timeout: '10m',
      result_file: path.join(repo, 'missing.md'),
      log_file: path.join(repo, 'missing.log'),
    });
    assert.equal(
      timedOutPacket.recovery.continue,
      'cospan flow continue flow-timeout-1 --timeout 20m'
    );
    assert.equal(timedOutPacket.recovery.restart, null);
    assert.match(timedOutPacket.recovery.rerun, /cospan flow demo --timeout 20m/);
    const obsDirect = readTerminalObservation(
      {
        id: 'flow-blk',
        target: 'flow',
        model: 'demo',
        status: 'attention',
        reason: 'blocked',
        started_at: new Date().toISOString(),
        finished_at: new Date().toISOString(),
        result_file: path.join(repo, 'missing.md'),
        log_file: path.join(repo, 'missing.log'),
      },
      'attention'
    );
    assert.match(obsDirect.summary, /blocker/i);
  } finally {
    rmFlowDir(repo);
    rmFlowDir(`${repo}-cospan-cfg`);
  }
});

test('MCP cospan_flow uses explicit flow run so a flow named "list" executes cleanly', async () => {
  const repo = makeTempGitRepo('cospan-flow-list-name-');
  const cfgDir = `${repo}-cospan-cfg`;
  const env = {
    COSPAN_BIN: BIN,
    AGY_BIN: FAKE_FLOW_CLI,
    CODEX_BIN: FAKE_FLOW_CLI,
    COSPAN_HOME: cfgDir,
    COSPAN_CONFIG_DIR: cfgDir,
  };
  try {
    const flowDir = path.join(repo, '.cospan', 'flows');
    fs.mkdirSync(flowDir, { recursive: true });
    fs.writeFileSync(
      path.join(flowDir, 'list.mjs'),
      'export default async ({ prompt }) => `RAN_LIST_FLOW:${prompt}`;\n'
    );
    const startRes = await callTool(
      BIN,
      'cospan_flow',
      { cwd: repo, flow: 'list', prompt: 'hello-list' },
      { env }
    );
    assert.equal(startRes.isError, false, JSON.stringify(startRes));
    const { flow_id: flowId } = JSON.parse(startRes.content[0].text);
    const waitRes = await callTool(
      BIN,
      'cospan_wait',
      { cwd: repo, id: flowId, timeout: '45s' },
      {
        env,
      }
    );
    assert.equal(waitRes.isError, false);
    assert.match(waitRes.content[0].text, /RAN_LIST_FLOW:hello-list/);
  } finally {
    rmFlowDir(repo);
    rmFlowDir(cfgDir);
  }
});

test('saveFlowTrace surfaces write errors and trace coalesces interleaved groupIds', () => {
  const trace = createFlowTrace({
    flowId: 'flow-interleaved',
    flowName: 'parallel-refine',
    startedAt: '2026-11-25T00:00:00.000Z',
  });
  trace.record({ stage: 'reviewA:eval0', groupId: 'reviewA#1', target: 'codex', durationMs: 100 });
  trace.record({ stage: 'reviewB:eval0', groupId: 'reviewB#2', target: 'agy', durationMs: 120 });
  trace.record({ stage: 'reviewA:fix1', groupId: 'reviewA#1', target: 'agy', durationMs: 200 });
  trace.record({ stage: 'reviewB:fix1', groupId: 'reviewB#2', target: 'codex', durationMs: 250 });
  trace.record({ stage: 'final', groupId: null, target: 'agy', durationMs: 50 });
  trace.record({ stage: 'final', groupId: null, target: 'agy', durationMs: 60 });

  const summary = summarizeTrace(trace.toJSON());
  assert.deepEqual(
    summary.groups.map((g) => `${g.name}:${g.stepCount}:${g.fixRounds}`),
    ['reviewA:2:1', 'reviewB:2:1', 'final:2:0']
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-trace-err-'));
  const prevHome = process.env.COSPAN_HOME;
  try {
    const blockingFile = path.join(tmp, 'not-a-dir');
    fs.writeFileSync(blockingFile, 'block');
    process.env.COSPAN_HOME = blockingFile;
    assert.throws(() => saveFlowTrace(trace, tmp));
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    rmFlowDir(tmp);
  }
});

test('timeout validation, effective wait hint, UTF-8 decoding, and SIMPLIFY.md', async () => {
  assert.equal(parseValidSendTimeout('15m'), '15m');
  assert.throws(() => parseValidSendTimeout('0s'), /invalid timeout/);
  assert.throws(() => parseValidSendTimeout('bogus'), /invalid timeout/);
  assert.throws(() => parseValidSendTimeout('500m'), /exceeds maximum/);
  assert.throws(() => agent('agy/gemini-4-neon', { timeout: '0s' }), /invalid timeout/);
  assert.throws(() => agent('agy/gemini-4-neon', { timeout: '999m' }), /exceeds maximum/);

  assert.match(renderAgyFlowSkill(), /Follow SIMPLIFY\.md\./);
  assert.match(renderCodexFlowSkill(), /Follow SIMPLIFY\.md\./);

  // Verify orchestrate wait hint uses effective timeout across workers (5m + default 60m -> 60m)
  const repo = makeTempGitRepo('cospan-orch-wait-');
  const tmpScript = path.join(repo, 'utf8-chunks.mjs');
  try {
    fs.writeFileSync(
      tmpScript,
      [
        "const buf = Buffer.from('你好世界🚀'.repeat(40), 'utf8');",
        'for (let i = 0; i < buf.length; i += 2) process.stdout.write(buf.subarray(i, i + 2));',
      ].join('\n')
    );
    const decoded = await runCliAsync(tmpScript, [], { cwd: repo });
    assert.equal(decoded.exitCode, 0);
    assert.equal(decoded.stdout.includes('\uFFFD'), false, 'UTF-8 chunks must not corrupt');
    assert.equal(decoded.stdout, '你好世界🚀'.repeat(40));

    const fakeLead = path.join(repo, 'fake-lead.mjs');
    fs.writeFileSync(
      fakeLead,
      [
        "import fs from 'node:fs';",
        "const p = fs.readFileSync(0, 'utf8');",
        'const evt = [',
        '  { event: "init", init: { conversation_id: "c1" } },',
        '  { event: "result", result: { status: "OK", conversation_id: "c1", response: p } },',
        '];',
        'for (const e of evt) process.stdout.write(JSON.stringify(e) + "\\n");',
      ].join('\n'),
      { mode: 0o755 }
    );
    const orchFlow = path.join(repo, 'orch-wait-hint.mjs');
    fs.writeFileSync(
      orchFlow,
      [
        "import { agent, orchestrate } from 'cospan/flow';",
        "const lead = agent('agy/gemini-4-neon');",
        "const fast = agent('agy/gemini-4-flash', { timeout: '5m' });",
        "const normal = agent('codex/gpt-6.2-sol');",
        'export default async () => orchestrate("plan", { lead, workers: { fast, normal } });',
      ].join('\n')
    );
    const res = runFlowCospan(['flow', orchFlow, '--foreground', '--prompt', 'go'], {
      cwd: repo,
      env: { AGY_BIN: fakeLead },
    });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /wait <job-id-1> \[<job-id-2> \.\.\.\] --timeout 60m/);
  } finally {
    rmFlowDir(repo);
    rmFlowDir(`${repo}-cospan-cfg`);
  }
});

test('CospanBoard pauses background polling while document.hidden is true', async () => {
  await withBoardDom(async ({ CospanBoard, container, timeouts, setHidden }) => {
    setHidden(true);
    let fetchCount = 0;
    const board = CospanBoard.mount(container, {
      host: 'agy',
      async fetchRepos() {
        fetchCount++;
        return { repos: [], session_count: 0 };
      },
    });
    await settle();
    assert.equal(fetchCount, 0, 'hidden sidebar must issue 0 polling requests on mount');
    assert.equal(timeouts.size, 0, 'hidden sidebar must schedule 0 poll timers');

    setHidden(false);
    await settle();
    assert.equal(fetchCount, 1, 'becoming visible triggers refresh');
    assert.ok(timeouts.size, 'visible tab schedules poll timer');

    setHidden(true);
    assert.equal(timeouts.size, 0, 'hiding tab clears poll timer');
    board.destroy();
    setHidden(false);
    assert.equal(fetchCount, 1, 'destroy disconnects the visibility listener');
  });
});
