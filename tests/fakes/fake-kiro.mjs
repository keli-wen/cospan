#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const CHAT_HELP_TEXT = [
  'Usage: kiro-cli chat [OPTIONS] [INPUT]',
  'Options:',
  '      --resume-id <SESSION_ID>',
  '      --model <MODEL>',
  '      --effort <EFFORT>',
  '  -a, --trust-all-tools',
  '      --trust-tools <TOOL_NAMES>',
  '      --no-interactive',
  '      --workspace-trust <TRUST>',
  '      --output-format <OUTPUT_FORMAT>',
  '      --v3',
].join('\n');

const emit = (type, data) => process.stdout.write(JSON.stringify({ type, data }) + '\n');

function parseArgs(argv) {
  const st = {
    subcmd: argv[0] || null,
    v3: false,
    noInteractive: false,
    outputFormat: 'text',
    resumeId: null,
    model: 'inherit',
    effort: 'inherit',
    sandbox: false,
    trustAll: false,
    trustTools: null,
    workspaceTrust: 'default',
    positional: [],
  };
  const values = {
    '--output-format': (v) => (st.outputFormat = v),
    '--resume-id': (v) => (st.resumeId = v),
    '--model': (v) => (st.model = v),
    '--effort': (v) => (st.effort = v),
    '--trust-tools': (v) => (st.trustTools = v),
    '--workspace-trust': (v) => (st.workspaceTrust = v),
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--v3') st.v3 = true;
    else if (a === '--no-interactive') st.noInteractive = true;
    else if (a === '--sandbox') st.sandbox = true;
    else if (a === '-a' || a === '--trust-all-tools') st.trustAll = true;
    else if (a.startsWith('--trust-tools=')) st.trustTools = a.slice('--trust-tools='.length);
    else if (a.startsWith('--workspace-trust='))
      st.workspaceTrust = a.slice('--workspace-trust='.length);
    else if (values[a]) values[a](argv[++i] ?? '');
    else if (a.startsWith('-')) {
      process.stderr.write(`error: unexpected argument '${a}' found\n`);
      process.exit(2);
    } else st.positional.push(a);
  }
  return st;
}

const argv = process.argv.slice(2);
if (argv.includes('--version') || argv.includes('-V')) {
  process.stdout.write('kiro-cli 3.14.0-fake\n');
  process.exit(0);
}
if (argv[0] === 'chat' && (argv.includes('--help') || argv.includes('-h'))) {
  process.stdout.write(`${CHAT_HELP_TEXT}\n`);
  process.exit(0);
}

const st = parseArgs(argv);
if (st.subcmd !== 'chat' || !st.v3 || !st.noInteractive || st.outputFormat !== 'stream-json') {
  process.stderr.write(
    'fake-kiro: expected chat --v3 --no-interactive --output-format stream-json\n'
  );
  process.exit(2);
}
if (process.env.FAKE_KIRO_UNAUTH === '1') {
  emit('runError', {
    sessionId: null,
    stage: 'auth',
    message:
      'Not logged in. Set the KIRO_API_KEY environment variable or run `kiro-cli login` first.',
  });
  process.exit(1);
}

const prompt = st.positional.length ? st.positional.join(' ') : fs.readFileSync(0, 'utf8');
const sessionId = st.resumeId || 'sess_kiro_314';
emit('runStarted', { sessionId });

if (process.env.FAKE_KIRO_RUN_ERROR === '1') {
  emit('runError', { sessionId, stage: 'turn', message: 'Simulated kiro runError' });
  process.exit(0);
}
if (process.env.FAKE_KIRO_INTERRUPTED === '1') {
  emit('runInterrupted', { sessionId, message: 'Simulated kiro interruption' });
  process.exit(0);
}
if (process.env.FAKE_KIRO_EMPTY_REPLY === '1') {
  emit('sessionUpdate', {
    sessionId,
    update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking' } },
  });
  emit('runFinished', {
    sessionId,
    status: 'success',
    stopReason: 'end_turn',
    finalText: '',
    finalTextTruncated: false,
  });
  process.exit(0);
}

const touchFile = process.env.FAKE_KIRO_TOUCH_FILE;
const tool = touchFile
  ? { id: 'kc-w1', name: 'fs_write', kind: 'edit', path: touchFile, out: 'ok' }
  : { id: 'kc-r1', name: 'read_file', kind: 'read', path: 'README.md', out: '# temp repo' };
if (touchFile) fs.writeFileSync(path.join(process.cwd(), touchFile), 'touched by fake-kiro\n');
emit('sessionUpdate', {
  sessionId,
  update: {
    sessionUpdate: 'tool_call',
    toolCallId: tool.id,
    toolName: tool.name,
    kind: tool.kind,
    status: 'in_progress',
    rawInput: { path: tool.path },
  },
});
emit('sessionUpdate', {
  sessionId,
  update: {
    sessionUpdate: 'tool_call_update',
    toolCallId: tool.id,
    status: 'completed',
    rawOutput: tool.out,
    ...(touchFile ? { locations: [{ path: touchFile }] } : {}),
  },
});

const summary =
  `Status: DONE\nkiro_model=${st.model} effort=${st.effort} sandbox=${st.sandbox} ` +
  `trust_all=${st.trustAll} trust_tools=${st.trustTools ?? 'none'} ` +
  `workspace_trust=${st.workspaceTrust} resumed=${Boolean(st.resumeId)} session=${sessionId}\n` +
  `prompt_echo=${prompt}`;

const mid = Math.floor(summary.length / 2);
for (const text of [summary.slice(0, mid), summary.slice(mid)]) {
  emit('sessionUpdate', {
    sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
  });
}

if (process.env.FAKE_KIRO_MISSING_COMPLETION === '1') process.exit(0);
if (process.env.FAKE_KIRO_MALFORMED_COMPLETION === '1') {
  emit('runFinished', { sessionId, status: 'success' });
  process.exit(0);
}
if (process.env.FAKE_KIRO_DENIED === '1') {
  emit('runFinished', {
    sessionId,
    status: 'error',
    stopReason: 'refusal',
    message: 'Tool execution denied by policy',
  });
  process.exit(0);
}
if (process.env.FAKE_KIRO_TRUNCATED === '1') {
  emit('runFinished', {
    sessionId,
    status: 'success',
    stopReason: 'end_turn',
    finalText: summary.slice(0, 12),
    finalTextTruncated: true,
  });
  process.exit(0);
}

emit('runFinished', {
  sessionId,
  status: 'success',
  stopReason: 'end_turn',
  finalText: summary,
  finalTextTruncated: false,
});

if (process.env.FAKE_KIRO_NONZERO_AFTER_END === '1') {
  process.stderr.write('Simulated post-turn crash\n');
  process.exit(1);
}
process.exit(0);
