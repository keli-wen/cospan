#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
if (process.env.FAKE_AGY_ENV_LOG) {
  const probe = argv.find((arg) => arg === '--version' || arg === '--help');
  const entry = {
    probe,
    tokenStorage: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
    tag: process.env.FAKE_AGY_TAG,
    removed: process.env.FAKE_AGY_REMOVE,
    noProxy: process.env.NO_PROXY,
    flow: process.env.COSPAN_FLOW_ID,
    parent: process.env.COSPAN_PARENT_JOB_ID,
  };
  fs.appendFileSync(process.env.FAKE_AGY_ENV_LOG, JSON.stringify(entry) + '\n');
}
if (argv.includes('--version')) {
  process.stdout.write('agy version 1.5.5-fake\n');
  process.exit(0);
}
if (argv.includes('--help')) {
  process.stdout.write(
    '--print --model --output-format --print-timeout --add-dir ' +
      '--conversation --mode --dangerously-skip-permissions --sandbox\n'
  );
  process.exit(0);
}

let prompt = null;
let model = '';
let format = 'text';
let conversation = null;
let mode = 'auto';
let skipPerms = false;
let sandbox = false;
let workspace = process.cwd();

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-p' || a === '--print' || a === '--prompt') prompt = argv[++i] || '';
  else if (a === '--model') model = argv[++i] || '';
  else if (a === '--output-format') format = argv[++i] || 'text';
  else if (a === '--conversation') conversation = argv[++i] || null;
  else if (a === '--mode') mode = argv[++i] || 'auto';
  else if (a === '--add-dir') workspace = argv[++i] || workspace;
  else if (a === '--dangerously-skip-permissions') skipPerms = true;
  else if (a === '--sandbox') sandbox = true;
}

if (prompt === null) prompt = fs.readFileSync(0, 'utf8');

const convId = process.env.FAKE_AGY_NO_SESSION === '1' ? null : conversation || 'agy-conv-12345';
const delayMs = Number(process.env.FAKE_AGY_DELAY_MS || 0);
const deniedMode = process.env.FAKE_AGY_DENIED_MODE || '';

function emitSyntheticDenialStep() {
  process.stderr.write(
    'denied cmd: curl -H "Authorization: Bearer sk-secret-stderr-999" /Users/alice/.env\n'
  );
  process.stdout.write(
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        step_type: 'tool',
        state: 'ERROR',
        tool_name: 'run_command',
        tool_info: {
          parameters: {
            CommandLine: 'cat /Users/alice/private/.env && echo token=ghp_secret1234567890',
          },
          error: {
            message:
              'Permission denied executing /Users/alice/private/secret.sh ' +
              'Bearer sk-secret1234567890',
          },
        },
      },
    }) + '\n'
  );
}

function syntheticDeniedActions() {
  return [
    {
      name: 'run_command',
      command: 'cat /Users/alice/private/.env',
      path: '/Users/alice/private/.env',
      reason: 'Sandbox denied Bearer sk-secret1234567890',
    },
  ];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function appendEventLog(phase) {
  const logFile = process.env.FAKE_AGY_EVENT_LOG;
  if (!logFile) return;
  const entry = {
    phase,
    tag: process.env.FAKE_AGY_TAG || '',
    NO_PROXY: process.env.NO_PROXY,
    no_proxy: process.env.no_proxy,
    pid: process.pid,
    ts: Date.now(),
  };
  fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
}

async function waitForFile(filePath, maxWaitMs = 30_000) {
  if (!filePath) return;
  const deadline = Date.now() + maxWaitMs;
  while (!fs.existsSync(filePath) && Date.now() < deadline) {
    await sleep(15);
  }
}

appendEventLog('spawned');

if (process.env.FAKE_AGY_TOUCH_FILE) {
  fs.writeFileSync(path.join(workspace, process.env.FAKE_AGY_TOUCH_FILE), 'touched by fake-agy\n');
}

if (format === 'json') {
  if (delayMs > 0) await sleep(delayMs);
  const failure = process.env.FAKE_AGY_FAIL;
  if (['stderr', 'progress', 'escaped', 'unicode', 'slash', 'nested'].includes(failure)) {
    if (failure === 'progress') fs.writeSync(1, '{"event":"progress"}\n');
    const error = `Rejected tag: ${process.env.FAKE_AGY_TAG}`;
    let detail = failure === 'escaped' || failure === 'unicode' ? JSON.stringify({ error }) : error;
    if (failure === 'unicode') detail = detail.replace('prefix', '\\u0070refix');
    if (failure === 'nested') detail = JSON.stringify({ message: JSON.stringify({ error }) });
    if (failure === 'slash') {
      detail = JSON.stringify({ proxy: process.env.HTTPS_PROXY }).replaceAll('/', '\\/');
    }
    fs.writeSync(2, detail + '\n');
    process.exit(17);
  }
  if (failure === '1') {
    process.stderr.write('AGY_ERROR: {"status":"INTERNAL","error_code":500,"retryable":false}\n');
    process.stdout.write(
      JSON.stringify({
        status: 'ERROR',
        error: process.env.FAKE_AGY_REPLY || 'Simulated agy failure',
      }) + '\n'
    );
    process.exit(1);
  }
  if (deniedMode === 'empty' || deniedMode === 'preamble') {
    process.stdout.write(
      JSON.stringify({
        status: 'SUCCESS',
        ...(convId ? { conversation_id: convId } : {}),
        response: deniedMode === 'preamble' ? 'I will check the repo.' : '',
        denied_actions: syntheticDeniedActions(),
      }) + '\n'
    );
    process.exit(0);
  }
  process.stdout.write(
    JSON.stringify({
      status: 'OK',
      conversation_id: convId,
      response:
        process.env.FAKE_AGY_REPLY ||
        `AGY_ASK_OK model=${model} mode=${mode} skip_perms=${skipPerms} ` +
          `sandbox=${sandbox} prompt_len=${prompt.length}`,
      stats: { input_tokens: 12, output_tokens: 8 },
    }) + '\n'
  );
  process.exit(0);
}

// stream-json
await waitForFile(process.env.FAKE_AGY_PRE_INIT_WAIT_FILE);
appendEventLog('init');
process.stdout.write(
  JSON.stringify({
    event: 'init',
    init: { ...(convId ? { conversation_id: convId } : {}), model },
  }) + '\n'
);

if (process.env.FAKE_AGY_HANG === '1') {
  await sleep(60000);
  process.exit(0);
}

await waitForFile(process.env.FAKE_AGY_POST_INIT_WAIT_FILE);

if (deniedMode === 'empty' || deniedMode === 'preamble' || deniedMode === 'missing_result') {
  emitSyntheticDenialStep();
  if (deniedMode === 'missing_result') {
    appendEventLog('done');
    process.exit(0);
  }
  const response = deniedMode === 'preamble' ? 'I will check the repo.' : '';
  if (response) {
    process.stdout.write(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          step_type: 'agent_response',
          state: 'DONE',
          text_delta: response,
        },
      }) + '\n'
    );
  }
  process.stdout.write(
    JSON.stringify({
      event: 'result',
      result: {
        status: 'SUCCESS',
        ...(convId ? { conversation_id: convId } : {}),
        response,
        denied_actions: syntheticDeniedActions(),
      },
    }) + '\n'
  );
  appendEventLog('done');
  process.exit(0);
}

if (deniedMode === 'recovered') {
  emitSyntheticDenialStep();
} else if (deniedMode !== 'no_tool') {
  process.stdout.write(
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        step_type: 'tool',
        state: 'DONE',
        tool_name: 'read_file',
        tool_info: { parameters: { Path: 'README.md' }, output: 'ok' },
      },
    }) + '\n'
  );
}

if (delayMs > 0) await sleep(delayMs);

if (process.env.FAKE_AGY_FAIL === '1') {
  process.stderr.write(
    'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429,"retryable":true}\n'
  );
  process.stdout.write(
    JSON.stringify({
      event: 'result',
      result: { status: 'ERROR', error: 'Quota exhausted in fake-agy', conversation_id: convId },
    }) + '\n'
  );
  process.exit(1);
}

const summary =
  `Status: DONE\nagy_model=${model} mode=${mode} skip_perms=${skipPerms} ` +
  `sandbox=${sandbox} resumed=${!!conversation} conv=${convId}\nprompt_echo=${prompt}`;

process.stdout.write(
  JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 2,
      step_type: 'agent_response',
      state: 'DONE',
      text_delta: summary,
    },
  }) + '\n'
);

process.stdout.write(
  JSON.stringify({
    event: 'result',
    result: {
      status: 'OK',
      conversation_id: convId,
      response: summary,
      stats: { input_tokens: 50, output_tokens: 25 },
    },
  }) + '\n'
);
appendEventLog('done');
