#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const isCodex = argv[0] === 'exec';

if (argv.includes('--version') || argv.includes('-V')) {
  process.stdout.write(isCodex ? 'codex-cli 0.167.2-fake\n' : 'agy version 1.5.5-fake\n');
  process.exit(0);
}
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(
    '--print --model --output-format --print-timeout --add-dir --conversation --mode ' +
      '--dangerously-skip-permissions --sandbox --json --ephemeral --skip-git-repo-check ' +
      '--dangerously-bypass-approvals-and-sandbox --config\n'
  );
  process.exit(0);
}

function parseAgyArgs(args) {
  let conversation = null;
  let mode = 'auto';
  let model = 'default';
  let workspace = process.cwd();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--conversation') conversation = args[++i] || null;
    else if (a === '--mode') mode = args[++i] || 'auto';
    else if (a === '--model') model = args[++i] || '';
    else if (a === '--add-dir') workspace = args[++i] || workspace;
  }
  return {
    sessionId: conversation || `agy-sess-${randomUUID().slice(0, 8)}`,
    resumed: Boolean(conversation),
    readonlyFlag: mode === 'plan',
    model,
    workspace,
  };
}

const SKIP_BOOL_FLAGS = new Set([
  '--json',
  '--skip-git-repo-check',
  '--ephemeral',
  '--dangerously-bypass-approvals-and-sandbox',
]);
const SKIP_VALUE_FLAGS = new Set(['-s', '--sandbox', '-c', '--config']);

function parseCodexArgs(args) {
  const resumed = args[1] === 'resume';
  const rest = resumed ? args.slice(2) : args.slice(1);
  let model = 'default';
  let workspace = process.cwd();
  const positionals = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (SKIP_BOOL_FLAGS.has(a)) continue;
    if (SKIP_VALUE_FLAGS.has(a)) i += 1;
    else if (a === '-m' || a === '--model') model = rest[++i] || '';
    else if (a === '-C' || a === '--cd') workspace = rest[++i] || workspace;
    else positionals.push(a);
  }
  const sessionId = resumed
    ? positionals[0] || 'codex-resumed'
    : `codex-${randomUUID().slice(0, 8)}`;
  return { sessionId, resumed, readonlyFlag: false, model, workspace };
}

const parsed = isCodex ? parseCodexArgs(argv) : parseAgyArgs(argv);
const prompt = fs.readFileSync(0, 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function emitResponse(text) {
  const lines = isCodex
    ? [
        { type: 'thread.started', thread_id: parsed.sessionId },
        { type: 'turn.started' },
        { type: 'item.completed', item: { id: 'msg_1', type: 'agent_message', text } },
        { type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 10 } },
      ]
    : [
        { event: 'init', init: { conversation_id: parsed.sessionId } },
        {
          event: 'result',
          result: { status: 'OK', conversation_id: parsed.sessionId, response: text },
        },
      ];
  for (const evt of lines) process.stdout.write(JSON.stringify(evt) + '\n');
}

function emitJsonVerdict(payload) {
  emitResponse(`Status: DONE\n<cospan-json>${JSON.stringify(payload)}</cospan-json>`);
  process.exit(0);
}

function readWorkspaceFile(relPath) {
  const full = path.join(parsed.workspace, relPath);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
}

function writeWorkspaceFile(relPath, content) {
  const full = path.join(parsed.workspace, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function hasNoRawDiffHunks(text) {
  return !text.includes('@@ ') && !text.includes('```diff');
}

function handleOrchestratorPrompt() {
  if (!prompt.includes('## Worker Selection Table')) {
    process.stderr.write('Missing Worker Selection Table in orchestrate prompt\n');
    process.exit(1);
  }
  const binMatch = /node "([^"]+cospan\.mjs)" flow spawn/u.exec(prompt);
  const cospanBin = binMatch ? binMatch[1] : null;
  if (!cospanBin) {
    process.stderr.write('Missing cospanBin in orchestrator prompt\n');
    process.exit(1);
  }
  const subtasks = ['SUBTASK_API', 'SUBTASK_UI', 'SUBTASK_TESTS'];
  const ids = subtasks.map((sub) => {
    const r = spawnSync(
      process.execPath,
      [cospanBin, 'flow', 'spawn', 'worker', '--json', '--prompt', sub],
      { cwd: parsed.workspace, env: process.env, encoding: 'utf8' }
    );
    return JSON.parse(r.stdout).job_id;
  });
  const batchWait = spawnSync(process.execPath, [cospanBin, 'wait', ...ids, '--timeout', '60s'], {
    cwd: parsed.workspace,
    env: process.env,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (batchWait.status !== 0) {
    process.stderr.write(`Batch wait failed (${batchWait.status}): ${batchWait.stderr}\n`);
    process.exit(1);
  }
  emitResponse(
    `Status: DONE\nOrchestrator dynamically spawned ${ids.length} workers:\n${batchWait.stdout}`
  );
  process.exit(0);
}

const REWORK_ACTIONS = [
  [
    'Please guard null user in src/api.js',
    'src/api.js',
    'export const api = (user) => (user ? 1 : 0);\n',
    'Lead fixed null guard',
  ],
  [
    'FIX_STEP_1',
    'src/feature.js',
    'export const feature = "RAW_DIFF_SENTINEL_V1";\n',
    'Applied fix 1',
  ],
  [
    'FIX_STEP_2',
    'src/feature.js',
    'export const feature = "RAW_DIFF_SENTINEL_V2";\n',
    'Applied fix 2',
  ],
  [
    'SIMPLIFY_FEATURE',
    'src/feature.js',
    'export const feature = "SIMPLE_V3";\n',
    'Simplified feature',
  ],
  ['ADD_GATE_MARKER', 'src/gate.txt', 'GATE_OK\n', 'Added gate marker'],
];

function handleReworkPrompt() {
  for (const [needle, file, content, msg] of REWORK_ACTIONS) {
    if (prompt.includes(needle)) {
      writeWorkspaceFile(file, content);
      emitResponse(`Status: DONE\n${msg} on session=${parsed.sessionId}`);
      process.exit(0);
    }
  }
  if (prompt.includes('IMPROVE_PROSE')) {
    emitResponse('Status: DONE\nDraft RFC v1: clarified trade-offs and rollback plan');
    process.exit(0);
  }
}

function hasAll(text, needles) {
  return needles.every((n) => text.includes(n));
}

function hasNone(text, needles) {
  return needles.every((n) => !text.includes(n));
}

const INITIAL_EVAL_RULES = [
  {
    tag: 'PROSE_CRITERIA',
    need: ['Draft RFC v0'],
    forbid: ['## Progressive Inspection', 'Base Commit:'],
    summary: 'Clarify prose',
    feedback: 'IMPROVE_PROSE',
  },
  {
    tag: 'TWO_FIX_CRITERIA',
    need: [
      '## Progressive Inspection (L0 Manifest)',
      '?? src/feature.js',
      '### Diff Stat',
      'README.md',
    ],
    forbid: ['RAW_DIFF_SENTINEL_V0'],
    summary: 'Needs fix 1',
    feedback: 'FIX_STEP_1',
  },
  {
    tag: 'SIMPLIFY_CRITERIA',
    need: ['## Progressive Inspection (L0 Manifest)', 'src/feature.js'],
    forbid: ['RAW_DIFF_SENTINEL_'],
    summary: 'Simplify feature module',
    feedback: 'SIMPLIFY_FEATURE',
  },
];

function handleInitialEvalPrompt() {
  if (prompt.includes('PASS_IMMEDIATELY')) {
    emitJsonVerdict({ verdict: 'pass', summary: 'Ready immediately' });
  }
  if (prompt.includes('BLOCK_IMMEDIATELY')) {
    emitJsonVerdict({ verdict: 'blocked', summary: 'Requires human decision' });
  }
  for (const rule of INITIAL_EVAL_RULES) {
    if (!prompt.includes(rule.tag)) continue;
    const ok =
      hasNoRawDiffHunks(prompt) && hasAll(prompt, rule.need) && hasNone(prompt, rule.forbid);
    emitJsonVerdict({
      verdict: ok ? 'revise' : 'blocked',
      summary: ok ? rule.summary : `L0 check failed on ${rule.tag}`,
      feedback: rule.feedback,
    });
  }
  const sawManifest =
    hasNoRawDiffHunks(prompt) &&
    hasAll(prompt, [
      '## Progressive Inspection (L0 Manifest)',
      'src/api.js',
      '?? src/ui.js',
      '?? src/api.test.js',
      '### Diff Stat',
    ]) &&
    !prompt.includes('export const api = 1;');
  const onDiskOk = readWorkspaceFile('src/api.js').includes('export const api = 1;');
  emitJsonVerdict({
    verdict: sawManifest && onDiskOk ? 'revise' : 'blocked',
    summary: sawManifest ? 'Guard null user in api.js' : 'Missing L0 manifest or leaked raw diff',
    feedback: 'Please guard null user in src/api.js',
  });
}

function confirmDiskExpectation({ relPath, expectedOnDisk, forbiddenInPrompt, passSummary }) {
  const ok =
    prompt.includes(relPath) &&
    !prompt.includes(forbiddenInPrompt) &&
    readWorkspaceFile(relPath).includes(expectedOnDisk);
  emitJsonVerdict({
    verdict: ok ? 'pass' : 'revise',
    summary: ok ? passSummary : `Expected update missing for ${relPath}`,
  });
}

function handleConfirmEvalPrompt() {
  if (!parsed.resumed || !hasNoRawDiffHunks(prompt)) {
    emitJsonVerdict({ verdict: 'blocked', summary: 'Expected resumed session without raw diff' });
  }
  if (prompt.includes('Draft RFC v1:')) {
    const ok = !prompt.includes('## Workspace Status');
    emitJsonVerdict({
      verdict: ok ? 'pass' : 'blocked',
      summary: ok ? 'Prose refined on resumed session' : 'Unexpected git delta for prose',
    });
  }
  if (prompt.includes('Applied fix 1')) {
    const ok =
      hasAll(prompt, ['## Workspace Status (L0 Manifest)', 'src/feature.js']) &&
      !prompt.includes('RAW_DIFF_SENTINEL_V1');
    emitJsonVerdict({
      verdict: ok ? 'revise' : 'blocked',
      summary: ok ? 'Needs fix 2' : 'Workspace manifest check failed on fix 1',
      feedback: 'FIX_STEP_2',
    });
  }
  const diskChecks = [
    ['Applied fix 2', 'src/feature.js', 'RAW_DIFF_SENTINEL_V2', 'Fix 2 verified'],
    ['Simplified feature', 'src/feature.js', 'SIMPLE_V3', 'Simplification verified'],
    ['Lead fixed null guard', 'src/api.js', 'user ? 1 : 0', 'Null guard verified'],
  ];
  for (const [needle, relPath, token, passSummary] of diskChecks) {
    if (!prompt.includes(needle)) continue;
    if (needle === 'Lead fixed null guard' && !prompt.includes('## Workspace Status')) {
      emitJsonVerdict({ verdict: 'blocked', summary: 'Missing workspace status header' });
    }
    confirmDiskExpectation({
      relPath,
      expectedOnDisk: token,
      forbiddenInPrompt: token,
      passSummary: `${passSummary} on resumed session`,
    });
  }
  emitJsonVerdict({ verdict: 'pass', summary: 'Confirmed on resumed session' });
}

function respondAndExit(text) {
  emitResponse(text);
  process.exit(0);
}

if (prompt.includes('PASS_IMMEDIATELY') && prompt.includes('scopedConstraints')) {
  emitJsonVerdict({ action: 'skip', reason: 'Scope is explicit' });
}
if (prompt.includes('TRIGGER_STEP_FAIL')) {
  process.stderr.write('Simulated analyst failure\n');
  process.exit(1);
}
if (prompt.includes('TRIGGER_HANG_STEP')) {
  const initEvt = isCodex
    ? { type: 'thread.started', thread_id: parsed.sessionId }
    : { event: 'init', init: { conversation_id: parsed.sessionId } };
  process.stdout.write(JSON.stringify(initEvt) + '\n');
  await sleep(60000);
  process.exit(0);
}
if (prompt.includes('TRIGGER_SLOW_STEP')) {
  const initEvt = isCodex
    ? { type: 'thread.started', thread_id: parsed.sessionId }
    : { event: 'init', init: { conversation_id: parsed.sessionId } };
  process.stdout.write(JSON.stringify(initEvt) + '\n');
  await sleep(1600);
  respondAndExit('Status: DONE\nSlow step completed');
}
if (prompt.includes('TRIGGER_SCHEMA_REPAIR')) {
  respondAndExit('Status: DONE\nOops I forgot the JSON tags on first turn!');
}
if (prompt.includes('Your previous response did not include valid structured JSON')) {
  respondAndExit('Status: DONE\n<cospan-json>{"items":["repaired"],"ok":true}</cospan-json>');
}
if (prompt.includes('SUBTASK_API')) {
  writeWorkspaceFile('src/api.js', 'export const api = 1;\n');
  spawnSync('git', ['add', 'src/api.js'], { cwd: parsed.workspace });
  spawnSync('git', ['commit', '-q', '-m', 'feat: add api'], { cwd: parsed.workspace });
  respondAndExit('Status: DONE\nDynamic worker 1 committed src/api.js');
}
if (prompt.includes('SUBTASK_UI')) {
  writeWorkspaceFile('src/ui.js', 'export const ui = true;\n');
  respondAndExit('Status: DONE\nDynamic worker 2 wrote src/ui.js');
}
if (prompt.includes('SUBTASK_TESTS')) {
  writeWorkspaceFile('src/api.test.js', 'export const t = 1;\n');
  respondAndExit('Status: DONE\nDynamic worker 3 wrote src/api.test.js');
}
if (prompt.includes('[cospan-flow orchestrate]')) handleOrchestratorPrompt();
if (prompt.includes('[Refine Round ')) handleReworkPrompt();
if (prompt.includes('[Refine Evaluation — Initial Check')) handleInitialEvalPrompt();
if (prompt.includes('[Refine Evaluation — Confirmation Check')) handleConfirmEvalPrompt();
if (prompt.includes('CODER_DEV_TASK')) {
  writeWorkspaceFile('README.md', '# flow test repo\nfeat-v0\n');
  writeWorkspaceFile('src/feature.js', 'export const feature = "RAW_DIFF_SENTINEL_V0";\n');
  respondAndExit(`Status: DONE\nImplemented feature v0 on session=${parsed.sessionId}`);
}
if (prompt.includes('PROSE_TASK')) respondAndExit('Status: DONE\nDraft RFC v0: initial outline');
if (prompt.includes('OPEN_PR_STEP')) {
  respondAndExit(
    `Status: DONE\nOpened PR on session=${parsed.sessionId} resumed=${parsed.resumed}`
  );
}

const roEnvelope = prompt.includes('Access mode: READ-ONLY');
emitResponse(
  `Status: DONE\nsession=${parsed.sessionId} resumed=${parsed.resumed} ` +
    `ro_flag=${parsed.readonlyFlag} ro_env=${roEnvelope} model=${parsed.model}`
);
