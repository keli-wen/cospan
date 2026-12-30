import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { piAdapter } from '../../src/runtime/harnesses/pi.mjs';
import { getTargetSpec } from '../../src/runtime/targets/catalog.mjs';
import { BUILTIN_CONFIG, TARGET_MODEL_SHORTCUTS } from '../../src/runtime/targets/config.mjs';
import { checkTargetCliContract } from '../../src/runtime/targets/contract-check.mjs';
import { resolveTarget } from '../../src/runtime/targets/registry.mjs';
import { FAKE_FILES } from '../helpers/paths.mjs';
import { rmTree } from '../helpers/windows.mjs';

const event = (type, fields) => ({ type, ...fields });
const assistant = (text, fields = {}) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  stopReason: 'stop',
  usage: { totalTokens: 32 },
  ...fields,
});
const messageEnd = (text, fields) => event('message_end', { message: assistant(text, fields) });
const agentEnd = (text, fields) => event('agent_end', { messages: [assistant(text, fields)] });
const settled = event('agent_settled', { aborted: false });

function runEvents(events, exitCode = 0) {
  const session = piAdapter.createStreamSession();
  for (const item of events) session.acceptEvent(item);
  return session.finalize(exitCode);
}

test('Pi uses native defaults, model mappings, and separate thinking levels', () => {
  assert.deepEqual(TARGET_MODEL_SHORTCUTS.pi, []);
  assert.deepEqual(piAdapter.resolveConfig({ config: BUILTIN_CONFIG }), {
    model: null,
    effort: null,
  });
  assert.deepEqual(
    piAdapter.resolveConfig({
      config: {
        defaults: { pi: { effort: 'high' } },
        mappings: { pi: { team: 'provider/model' } },
      },
      model: 'team',
    }),
    { model: 'provider/model', effort: 'high' }
  );
  assert.deepEqual(
    piAdapter.resolveConfig({
      model: ' vendor/model:high ',
      effort: 'off',
      config: BUILTIN_CONFIG,
    }),
    { model: 'vendor/model:high', effort: 'off' }
  );
  assert.throws(() => piAdapter.resolveConfig({ effort: 'ultra' }), /invalid --effort/);
  assert.throws(() => piAdapter.resolveConfig({ model: '--no-mcp' }), /invalid --model/);
});

test('Pi maps writable, readonly, ask, and resume flags and validates permissions', () => {
  const opts = { prompt: '@file & --literal prompt', workspace: '/repo' };
  const base = ['--mode', 'json', '--print'];
  const read = ['--tools', 'read,grep,find,ls', '--no-mcp', '--no-extensions', '--offline'];
  for (const [request, args] of [
    [{}, base],
    [{ readonly: true }, [...base, ...read]],
    [{ kind: 'ask', conversationId: 'ignored' }, [...base, '--no-session', ...read]],
    [
      { conversationId: 'sess-42', model: 'provider/m', effort: 'off' },
      [...base, '--session', 'sess-42', '--model', 'provider/m', '--thinking', 'off'],
    ],
  ]) {
    assert.deepEqual(piAdapter.buildInvocation({ ...opts, ...request }), {
      args,
      stdinText: opts.prompt,
      cwd: opts.workspace,
    });
  }
  assert.equal(piAdapter.humanResumeCommand('sess-42'), 'pi --session sess-42');
  for (const id of ['-bad', 'a/b', 'a&b', 'a b']) {
    assert.equal(piAdapter.humanResumeCommand(id), null);
    assert.throws(() => piAdapter.buildInvocation({ ...opts, conversationId: id }), /session ID/);
  }
  assert.throws(
    () => piAdapter.buildInvocation({ ...opts, effort: '--no-session' }),
    /invalid --effort/
  );
  for (const request of [{}, { readonly: true }, { kind: 'ask' }]) {
    assert.throws(
      () => piAdapter.buildInvocation({ ...opts, ...request, permissions: 'restricted' }),
      /has no native sandbox/
    );
  }
});

test('Pi drops stale assistants at new turn and message boundaries', () => {
  const first = [event('turn_start'), messageEnd('stale'), agentEnd('stale')];
  for (const boundary of [
    event('agent_start'),
    event('turn_start'),
    event('message_start', { message: { role: 'assistant' } }),
    event('message_start', { message: { role: 'user' } }),
  ]) {
    const outcome = runEvents([...first, boundary, agentEnd('stale'), settled]);
    assert.equal(outcome.reason, 'missing_result', boundary.type);
    assert.equal(outcome.payload, null);
  }
  const outcome = runEvents([
    ...first,
    settled,
    event('agent_start'),
    event('turn_start'),
    messageEnd('fresh'),
    agentEnd('stale'),
    settled,
  ]);
  assert.equal(outcome.payload.response, 'fresh');
  assert.equal(runEvents([...first, settled, event('agent_start')]).reason, 'missing_result');
});

test('Pi NDJSON handles CRLF, usage, and prototype-property event names', () => {
  const events = [
    event('session', { id: 'sess-42' }),
    event('turn_start'),
    event('message_start', { message: { role: 'assistant' } }),
    event('__proto__'),
    event('constructor'),
    event('toString'),
    event('message_update', { assistantMessageEvent: { type: 'text_delta', delta: 'partial' } }),
    messageEnd('final answer'),
    agentEnd('ignored history'),
    settled,
  ];
  const stdout = events.map((item) => JSON.stringify(item)).join('\r\n');
  const result = piAdapter.parseForegroundOutput({ stdout, stderr: '', exitCode: 0 });
  assert.equal(result.response, 'final answer');
  assert.equal(result.conversationId, 'sess-42');
  assert.deepEqual(result.usage, { totalTokens: 32 });
  assert.equal(result.native.stop_reason, 'stop');
});

test('Pi publishes the session only after an event that follows a persisted message', () => {
  const user = { role: 'user', content: 'hello' };
  for (const confirmation of [
    event('message_start', { message: assistant('') }),
    event('turn_end', { message: assistant('hello') }),
  ]) {
    const ids = [];
    const stream = piAdapter.createStreamSession({ onConversation: (id) => ids.push(id) });
    for (const item of [
      event('session', { id: 'sess-42' }),
      event('agent_start'),
      event('turn_start'),
      event('message_start', { message: user }),
      event('message_end', { message: user }),
    ]) {
      stream.acceptEvent(item);
      assert.deepEqual(ids, [], item.type);
    }
    stream.acceptEvent(confirmation);
    assert.deepEqual(ids, ['sess-42'], confirmation.type);
    stream.acceptEvent(event('turn_end', { message: assistant('hello') }));
    assert.deepEqual(ids, ['sess-42']);
  }
});

test('Pi failure assistant events do not confirm a new session', () => {
  for (const [fields, endsTurn] of [
    [{ stopReason: 'error', errorMessage: 'EACCES: permission denied' }, false],
    [{ stopReason: 'error' }, true],
    [{ stopReason: 'aborted' }, true],
    [{ errorMessage: 'EACCES: permission denied' }, true],
  ]) {
    const ids = [];
    const stream = piAdapter.createStreamSession({ onConversation: (id) => ids.push(id) });
    const message = assistant('', fields);
    for (const item of [
      event('session', { id: 'sess-42' }),
      event('message_end', { message: { role: 'user', content: 'hello' } }),
      event('message_start', { message }),
      event('message_end', { message }),
      ...(endsTurn ? [event('turn_end', { message })] : []),
      settled,
    ]) {
      stream.acceptEvent(item);
      assert.deepEqual(ids, [], item.type);
    }
    assert.equal(stream.finalize(0).reason, 'target_error');
  }
});

test('Pi compaction retains completed text and keeps retry and error outcomes distinct', () => {
  const compactStart = event('compaction_start', { reason: 'threshold' });
  const compactEnd = (attrs = {}) => event('compaction_end', { reason: 'threshold', ...attrs });
  const answer = [messageEnd('valid answer'), agentEnd('valid answer')];
  const beforeSettle = [...answer, compactStart, compactEnd()];
  assert.equal(runEvents(beforeSettle).reason, 'missing_result');
  assert.equal(runEvents([...beforeSettle, settled]).payload.response, 'valid answer');
  const eventFailure = compactEnd({ errorMessage: 'Threshold compaction failed' });
  const recovered = runEvents([...answer, compactStart, eventFailure, settled]);
  assert.equal(recovered.payload.response, 'valid answer');
  assert.deepEqual(recovered.native.recovered_stream_errors, ['Threshold compaction failed']);
  assert.equal(runEvents([...answer, settled, eventFailure]).payload.response, 'valid answer');

  const failed = [messageEnd('partial', { stopReason: 'length' }), agentEnd('partial')];
  const overflow = compactEnd({
    reason: 'overflow',
    errorMessage: 'Overflow recovery failed',
    willRetry: false,
  });
  const postTurn = runEvents([...answer, overflow, settled]);
  assert.equal(postTurn.payload.response, 'valid answer');
  assert.deepEqual(postTurn.native.recovered_stream_errors, ['Overflow recovery failed']);
  assert.equal(runEvents([...answer, settled, overflow]).payload.response, 'valid answer');

  const interrupted = { ...overflow, aborted: true };
  const aborted = runEvents([...failed, interrupted, event('agent_settled', { aborted: true })]);
  assert.equal(aborted.streamFailure, 'Overflow recovery failed');
  assert.equal(
    runEvents([...failed, { ...interrupted, errorMessage: undefined }, settled]).streamFailure,
    'Pi compaction was aborted.'
  );
  assert.match(runEvents([...failed, overflow, settled]).streamFailure, /Overflow recovery failed/);
  assert.match(runEvents([...failed, overflow]).streamFailure, /Overflow recovery failed/);
  const retry = compactEnd({ reason: 'overflow', willRetry: true });
  assert.equal(
    runEvents([...answer, retry, agentEnd('valid answer'), settled]).reason,
    'missing_result'
  );
  assert.equal(
    runEvents([...failed, retry, event('turn_start'), ...answer, settled]).payload.response,
    'valid answer'
  );
});

test('Pi reports terminal stream and assistant errors even when the CLI exits zero', () => {
  for (const [events, match] of [
    [[event('error', { error: { message: 'Explicit stream fault' } })], /Explicit stream fault/],
    [[messageEnd('ok'), settled, event('error', { message: 'Late fault' })], /Late fault/],
    [
      [messageEnd('', { stopReason: 'error', errorMessage: 'Provider failed' }), settled],
      /Provider failed/,
    ],
    [[messageEnd('partial', { stopReason: 'length' }), settled], /length/],
    [[messageEnd('calling', { stopReason: 'toolUse' }), settled], /toolUse/],
    [[messageEnd(''), settled], /non-empty/],
    [[event('agent_settled', { aborted: true })], /aborted/],
  ]) {
    const outcome = runEvents(events);
    assert.equal(outcome.reason, 'target_error');
    assert.equal(outcome.payload, null);
    assert.match(outcome.native.stream_error, match);
  }
  assert.match(runEvents([messageEnd('ok'), settled], 1).streamFailure, /code 1/);
});

test('Pi --help contract accepts native flags and reports drift', (t) => {
  const checked = checkTargetCliContract('pi', FAKE_FILES.pi);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  assert.equal(checked.probes_checked, 1);
  assert.equal(checked.verified_flags, 10);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pi-help-'));
  t.after(() => rmTree(root));
  const drifted = path.join(root, 'drifted.mjs');
  fs.writeFileSync(drifted, 'process.stdout.write("--mode --print --model\\n");\n');
  const rejected = checkTargetCliContract('pi', drifted);
  assert.equal(rejected.ok, false);
  assert.ok(rejected.missing_flags.some((flag) => flag.endsWith(': --thinking')));
  assert.ok(rejected.missing_flags.some((flag) => flag.endsWith(': --offline')));
});

test('Pi POSIX fallback list includes Homebrew and system npm launchers', () => {
  const { discovery } = getTargetSpec('pi');
  const home = path.resolve('example-home');
  const prefix = path.resolve('example-prefix');
  assert.deepEqual(
    discovery.posixFallbacks(home, {
      getEnv: (key) => (key === 'NPM_CONFIG_PREFIX' ? prefix : undefined),
    }),
    [
      path.join(prefix, 'bin', 'pi'),
      path.join(home, '.pi', 'agent', 'bin', 'pi'),
      path.join(home, '.local', 'bin', 'pi'),
      '/opt/homebrew/bin/pi',
      '/usr/local/bin/pi',
    ]
  );
  const [literalTilde] = discovery.posixFallbacks(home, {
    getEnv: (key) => (key === 'PI_CODING_AGENT_DIR' ? '~otheruser' : undefined),
  });
  assert.equal(literalTilde, path.resolve('~otheruser', 'bin', 'pi'));
});

for (const platform of ['win32', 'linux']) {
  test(`Pi discovery covers managed and npm installs with a minimal PATH (${platform})`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-pi-discovery-'));
    const originalHome = process.env.COSPAN_HOME;
    process.env.COSPAN_HOME = path.join(root, 'cospan');
    t.after(() => {
      if (originalHome === undefined) delete process.env.COSPAN_HOME;
      else process.env.COSPAN_HOME = originalHome;
      rmTree(root);
    });
    const home = path.join(root, 'home');
    const appData = path.join(root, 'roaming');
    const customDir = path.join(root, 'custom Pi agent');
    const prefix = path.join(root, 'custom npm');
    const win = platform === 'win32';
    const bin = win ? 'pi.cmd' : 'pi';
    const env = win ? { USERPROFILE: home, APPDATA: appData, Path: '' } : { HOME: home, PATH: '' };
    const pathKey = win ? 'Path' : 'PATH';
    const agentKey = win ? 'pi_coding_agent_dir' : 'PI_CODING_AGENT_DIR';
    const write = (dir) => {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, bin);
      fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
      return file;
    };
    const npm = write(win ? path.join(appData, 'npm') : path.join(home, '.local', 'bin'));
    const customNpm = write(win ? prefix : path.join(prefix, 'bin'));
    // POSIX PATH splitting treats a Windows drive colon as a separator.
    const canTestPath = win || !root.includes(':');
    const expect = (extra, binary, selection = 'fallback') =>
      assert.deepEqual(resolveTarget('pi', { platform, env: { ...env, ...extra } }), {
        binary,
        selection,
      });

    expect({}, npm);
    if (canTestPath) expect({ [pathKey]: path.dirname(customNpm) }, customNpm, 'path');
    const managed = write(path.join(home, '.pi', 'agent', 'bin'));
    expect({}, managed);
    expect({ [agentKey]: '   ', NPM_CONFIG_PREFIX: '   ' }, managed);
    expect({ [agentKey]: ' ~/.pi/agent ' }, managed);
    expect({ [agentKey]: '~' }, write(path.join(home, 'bin')));
    if (win) expect({ npm_config_prefix: ` ${prefix} ` }, customNpm);
    expect({ NPM_CONFIG_PREFIX: ` ${prefix} ` }, customNpm);
    const overridden = write(path.join(customDir, 'bin'));
    expect({ [agentKey]: ` ${customDir} ` }, overridden);
    const npmPath = canTestPath ? path.dirname(npm) : '';
    if (canTestPath) expect({ [agentKey]: customDir, [pathKey]: npmPath }, npm, 'path');
    expect({ PI_BIN: overridden, [pathKey]: npmPath }, overridden, 'env');
    fs.unlinkSync(npm);
    fs.unlinkSync(managed);
    expect({ NPM_CONFIG_PREFIX: prefix }, customNpm);
  });
}
