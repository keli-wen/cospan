import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getHarness } from '../../src/runtime/harnesses/index.mjs';
import { createSessionCapturer, parseJsonStdout } from '../../src/runtime/harnesses/shared.mjs';
import { createStreamOutcome } from '../../src/runtime/harnesses/stream-outcome.mjs';
import {
  boundSnapshot,
  bytes,
  createActivityTracker,
  createParser,
} from '../../src/runtime/observation.mjs';
import { atomicJSON } from '../../src/runtime/jobs/state-lock.mjs';
import { rmTree } from '../helpers/windows.mjs';

function outcome() {
  return createStreamOutcome({
    target: 'test',
    displayName: 'Test',
    tracker: createActivityTracker(),
  });
}

test('cancel, stream error, launch failure and protocol failure take precedence in order', () => {
  const stream = outcome();
  stream.confirmCompletion({ reply: 'done' });
  stream.markTerminalFailure('protocol failure');
  const ctx = { stopReason: 'canceled', streamError: Error(), spawnError: Error(), exitCode: 1 };
  for (const reason of ['canceled', 'stream_error', 'launch_error', 'target_error']) {
    const result = stream.finalize(ctx);
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.equal(result.payload, null);
    assert.equal(result.streamFailure, reason === 'target_error' ? 'protocol failure' : null);
    assert.equal(result.native.recovered_stream_errors, undefined);
    if (reason === 'canceled') ctx.stopReason = 'hard_timeout';
    if (reason === 'stream_error') delete ctx.streamError;
    if (reason === 'launch_error') delete ctx.spawnError;
  }
});

test('terminal failure is sticky and can upgrade a generic failure once', () => {
  const stream = outcome();
  stream.recordDiagnostic('first');
  stream.markTerminalFailure(' ');
  stream.recordDiagnostic('later');
  stream.confirmCompletion({ reply: 'late' });
  assert.equal(stream.finalize(0).streamFailure, 'first');
  assert.equal(stream.finalize(0).confirmedCompletion, false);

  const generic = outcome();
  generic.markTerminalFailure();
  generic.markTerminalFailure('quota exhausted');
  generic.markTerminalFailure('other failure');
  assert.equal(generic.finalize(0).streamFailure, 'quota exhausted');

  const late = outcome();
  late.confirmCompletion({ reply: 'done' });
  late.recordDiagnostic('late error');
  late.confirmCompletion({ reply: 'later result' });
  assert.equal(late.finalize(0).streamFailure, 'late error');
  assert.equal(late.finalize(0).payload, null);
});

test('hard timeout requires confirmed nonblank reply and suppresses recovered errors', () => {
  const stream = outcome();
  const ctx = { stopReason: 'hard_timeout', exitCode: null, signal: 'SIGTERM' };
  stream.recordDiagnostic('retry');
  stream.setCandidateReply('partial');
  assert.equal(stream.finalize(ctx).reason, 'hard_timeout');
  stream.confirmCompletion({ reply: '  ' });
  assert.equal(stream.finalize(ctx).reason, 'hard_timeout');
  stream.confirmCompletion({ reply: 'done', conversationId: 'session', usage: { tokens: 3 } });
  stream.setCandidateReply('late text');
  const result = stream.finalize(ctx);
  assert.equal(result.ok, true);
  assert.equal(result.cleanupWarning, true);
  assert.equal(result.reason, null);
  assert.deepEqual(result.payload, {
    response: 'done',
    conversation_id: 'session',
    usage: { tokens: 3 },
  });
  assert.equal(result.native.recovered_stream_errors, undefined);
  assert.deepEqual(stream.finalize(ctx), result);
  assert.equal(stream.finalize(0).cleanupWarning, false);
  stream.resetCompletion();
  assert.equal(stream.finalize(ctx).reason, 'hard_timeout');
  stream.confirmCompletion();
  assert.equal(stream.finalize(0).payload.response, '');
});

test('hard timeout takes precedence over numeric teardown exits', () => {
  for (const exitCode of [143, 1]) {
    const ctx = { exitCode, signal: null, stopReason: 'hard_timeout' };
    const stream = outcome();
    stream.recordDiagnostic('retry');
    stream.setCandidateReply('partial');
    const partial = stream.finalize(ctx);
    assert.equal(partial.ok, false);
    assert.equal(partial.reason, 'hard_timeout');
    assert.equal(partial.payload, null);

    stream.confirmCompletion({ reply: 'done' });
    const complete = stream.finalize(ctx);
    assert.equal(complete.ok, true);
    assert.equal(complete.cleanupWarning, true);
    assert.equal(complete.payload.response, 'done');
    assert.equal(complete.native.exit_code, exitCode);
    assert.equal(Object.hasOwn(complete.native, 'recovered_stream_errors'), false);
  }
});

test('explicit protocol failure wins during timeout teardown', () => {
  const stream = outcome();
  stream.confirmCompletion({ reply: 'done' });
  stream.markTerminalFailure('session save failed');
  const result = stream.finalize({ exitCode: 1, signal: null, stopReason: 'hard_timeout' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'target_error');
  assert.equal(result.streamFailure, 'session save failed');
  assert.equal(result.payload, null);
});

test('natural exits and signals fail even with confirmed output', () => {
  const stream = outcome();
  stream.noteStderr('failure detail');
  stream.confirmCompletion({ reply: 'done' });
  assert.equal(stream.finalize(1).streamFailure, 'Test exited with code 1: failure detail');
  const signaled = stream.finalize({ signal: 'SIGKILL' });
  assert.equal(signaled.native.exit_code, null);
  assert.equal(signaled.native.signal, 'SIGKILL');
  assert.equal(signaled.streamFailure, 'Test terminated by signal SIGKILL.');
  stream.resetCompletion();
  stream.recordDiagnostic('retry');
  stream.confirmCompletion();
  const exitFail = stream.finalize(1);
  assert.equal(exitFail.reason, 'target_error');
  assert.equal(exitFail.streamFailure, 'retry');
  assert.equal(exitFail.native.recovered_stream_errors, undefined);
  assert.equal(exitFail.payload, null);
  const sigFail = stream.finalize({ exitCode: null, signal: 'SIGKILL' });
  assert.equal(sigFail.reason, 'target_error');
  assert.equal(sigFail.streamFailure, 'Test terminated by signal SIGKILL: retry');
  assert.equal(sigFail.native.recovered_stream_errors, undefined);
  assert.equal(sigFail.payload, null);

  // DSH explicit final error overrides earlier error while blank final preserves prior error.
  const dshSpecific = getHarness('dsh').createStreamSession();
  dshSpecific.acceptEvent({ type: 'error', message: 'Upstream request failed' });
  dshSpecific.acceptEvent({
    type: 'final',
    reason: { kind: 'error', error: 'Provider quota exhausted' },
  });
  assert.equal(dshSpecific.finalize(0).streamFailure, 'Provider quota exhausted');
});

test('clean recovery fits the observation budget and preserves collection', () => {
  const stream = outcome();
  for (let i = 0; i < 12; i++) {
    const message = `${i} ${'中'.repeat(300)}`;
    stream.recordDiagnostic(message);
    stream.recordDiagnostic(message);
  }
  stream.confirmCompletion();
  const { native } = stream.finalize(0);
  const recovered = native.recovered_stream_errors;
  assert.equal(new Set(recovered).size, 5);
  assert.equal(recovered.length, 5);
  assert.ok(recovered.every((entry) => Buffer.byteLength(entry) <= 256));
  const command = 'cospan result test-1';
  const snapshot = boundSnapshot({ native, collection: { command } });
  assert.ok(bytes(snapshot) <= 8192);
  assert.equal(snapshot.collection.command, command);
  assert.equal(stream.finalize(null).native.recovered_stream_errors, undefined);
});

const protocols = [
  [
    'agy',
    {
      event: 'step_update',
      step_update: {
        step_index: 1,
        step_type: 'agent_response',
        text_delta: 'partial',
      },
    },
    { response: 'done' },
  ],
  [
    'claude',
    { type: 'assistant', message: { content: [{ type: 'text', text: 'partial' }] } },
    { type: 'result', result: 'done' },
  ],
  [
    'codex',
    { type: 'item.completed', item: { type: 'agent_message', text: 'partial' } },
    { type: 'turn.completed' },
  ],
  ['dsh', { type: 'text', delta: 'partial' }, { type: 'final', text: 'done' }],
  ['grok', { type: 'text', data: 'partial' }, { stopReason: 'end_turn', text: 'done' }],
];

for (const [target, partial, complete] of protocols) {
  test(`${target} requires completion and rejects abnormal foreground exits`, () => {
    const adapter = getHarness(target);
    const session = adapter.createStreamSession();
    session.acceptEvent(partial);
    const result = session.finalize(0);
    assert.equal(result.reason, 'missing_result');
    assert.equal(result.ok, false);
    assert.equal(result.payload, null);
    assert.equal(result.streamFailure, null);
    assert.equal(session.finalize({ stopReason: 'hard_timeout' }).reason, 'hard_timeout');

    const stdout = JSON.stringify(complete);
    assert.doesNotThrow(() => adapter.parseForegroundOutput({ stdout, exitCode: 0 }));
    for (const [ctx, message] of [
      [{ exitCode: null, signal: 'SIGKILL' }, /signal SIGKILL/],
      [{ exitCode: 1 }, /code 1/],
    ]) {
      assert.throws(() => adapter.parseForegroundOutput({ stdout, ...ctx }), message);
    }
  });
}

test('JSON foreground selection and session capture preserve protocol metadata', () => {
  assert.deepEqual(
    parseJsonStdout('log\n{"result":{"response":"ok"}}', {
      unwrapLine: (obj) => obj.result,
    }),
    { response: 'ok' }
  );
  assert.equal(parseJsonStdout('[1,2]', { selectArray: (items) => items.at(-1) }), 2);
  const ids = [];
  const session = createSessionCapturer((id) => ids.push(id));
  for (const id of [null, 'one', 'one', 'x'.repeat(257), '', 'two']) session.capture(id);
  assert.equal(session.id, 'two');
  assert.deepEqual(ids, ['one', 'two']);
});

test('atomicJSON replaces an existing file with newline-terminated JSON', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-atomic-'));
  t.after(() => rmTree(dir));
  const file = path.join(dir, 'state.json');
  atomicJSON(file, { previous: true });
  atomicJSON(file, { next: true });
  assert.equal(fs.readFileSync(file, 'utf8'), '{"next":true}\n');
});

test('default NDJSON record limit accepts a line larger than 8 MiB', () => {
  const length = 8 * 1024 * 1024 + 1;
  const sizes = [];
  const parser = createParser((event) => sizes.push(event.text.length), assert.fail);
  parser.write(Buffer.from(JSON.stringify({ text: 'x'.repeat(length) })));
  parser.end();
  assert.deepEqual(sizes, [length]);
});

test('agy relies on terminal denials, independent of earlier tool errors and reply text', () => {
  const agy = getHarness('agy');
  const toolError = {
    event: 'step_update',
    step_update: {
      step_index: 1,
      step_type: 'tool',
      tool_name: 'run_command',
      state: 'ERROR',
      tool_info: { error: { message: 'synthetic permission denied' } },
    },
  };
  for (const [response, hadError, denied, reason] of [
    [null, true, true, 'missing_result'],
    ['', true, true, 'permission_denied'],
    ['准备检查。', true, true, 'permission_denied'],
    ['Done?', false, true, 'permission_denied'],
    ['Recovered answer.', true, false, null],
    ['Direct answer.', false, false, null],
  ]) {
    const session = agy.createStreamSession();
    if (hadError) session.acceptEvent(toolError);
    if (response !== null) {
      session.acceptEvent({
        event: 'result',
        result: {
          status: 'SUCCESS',
          response,
          denied_actions: denied ? [{ name: 'run_command' }] : [],
        },
      });
    }
    const out = session.finalize(0);
    assert.equal(out.reason, reason);
    assert.equal(out.ok, !reason);
    assert.equal(out.payload?.response, reason ? undefined : response);
  }
});

test('agy redacts structured denials and preserves error precedence', () => {
  const agy = getHarness('agy');
  const result = {
    status: 'SUCCESS',
    response: '',
    denied_actions: [
      { name: 'run_command', command: 'cat /Users/example/.env', reason: 'Bearer example' },
      { name: 'ghp_1234567890EXAMPLE' },
      { action: 'pwd' },
    ],
  };
  const session = agy.createStreamSession();
  session.acceptEvent({ event: 'result', result });
  const denied = session.finalize(0);
  assert.equal(denied.reason, 'permission_denied');
  assert.equal(denied.native.denied_action_count, 3);
  assert.match(denied.streamFailure, /Check permissions/);
  assert.doesNotMatch(JSON.stringify(denied), /ghp_|pwd|Bearer|\/Users\/|run_command/);
  assert.equal(session.finalize({ stopReason: 'canceled' }).reason, 'canceled');
  assert.equal(session.finalize({ streamError: Error() }).reason, 'stream_error');
  assert.equal(session.finalize({ spawnError: Error() }).reason, 'launch_error');

  const failed = agy.createStreamSession();
  failed.acceptEvent({ event: 'result', result: { ...result, status: 'ERROR', error: 'Failed' } });
  assert.equal(failed.finalize(0).reason, 'target_error');

  for (const body of [result, { event: 'result', result }]) {
    assert.throws(() => agy.parseForegroundOutput({ stdout: JSON.stringify(body), exitCode: 0 }), {
      reason: 'permission_denied',
      message: /^agy reported 3 denied actions\. Check permissions/,
    });
  }
  const stdout = JSON.stringify({ status: 'SUCCESS', response: 'ok', denied_actions: [] });
  assert.equal(agy.parseForegroundOutput({ stdout, exitCode: 0 }).response, 'ok');
});
