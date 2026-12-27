import test from 'node:test';
import assert from 'node:assert/strict';
import { agyAdapter, resolveAgyModel } from '../../src/runtime/harnesses/agy.mjs';
import { codexAdapter, resolveCodexModelAndEffort } from '../../src/runtime/harnesses/codex.mjs';
import { boundSnapshot, bytes } from '../../src/runtime/observation.mjs';
import { BUILTIN_CONFIG } from '../../src/runtime/targets/config.mjs';

test('agy model resolution: gemini-helium-medium default, mappings, and overrides', () => {
  const emptyCfg = { defaults: {}, mappings: {} };
  assert.equal(resolveAgyModel({ kind: 'send', config: emptyCfg }), 'gemini-helium-medium');
  assert.equal(resolveAgyModel({ kind: 'ask', config: emptyCfg }), 'gemini-helium-medium');
  assert.equal(
    resolveAgyModel({ kind: 'send', effort: 'high', config: emptyCfg }),
    'gemini-helium-high'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'gemini-3.8-flash', config: emptyCfg }),
    'gemini-3.8-flash-medium'
  );
  // flash/argon retired upstream: no longer aliased, passed through verbatim even with --effort
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'flash', effort: 'low', config: emptyCfg }),
    'flash'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'carbon', config: emptyCfg }),
    'gemini-4-carbon-medium'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'argon', effort: 'low', config: emptyCfg }),
    'argon'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'hydrogen', config: BUILTIN_CONFIG }),
    'gemini-4-hydrogen-medium'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'opus', config: BUILTIN_CONFIG }),
    'claude-opus-5-5-medium'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'sonnet', config: BUILTIN_CONFIG }),
    'claude-sonnet-5-5-medium'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'hydrogen', effort: 'xhigh', config: BUILTIN_CONFIG }),
    'gemini-4-hydrogen-xhigh'
  );
  assert.equal(
    resolveAgyModel({
      kind: 'send',
      model: 'gemini-4-hydrogen',
      effort: 'xhigh',
      config: emptyCfg,
    }),
    'gemini-4-hydrogen-xhigh'
  );
  assert.equal(
    resolveAgyModel({
      kind: 'send',
      model: 'gemini-4-hydrogen-xhigh',
      effort: 'medium',
      config: emptyCfg,
    }),
    'gemini-4-hydrogen-medium'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'carbon', effort: 'xhigh', config: BUILTIN_CONFIG }),
    'gemini-4-carbon-high'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'gpt-oss-120b-medium', config: emptyCfg }),
    'gpt-oss-120b-medium'
  );

  const customCfg = {
    defaults: { agy: { model: 'gemini-4-carbon-medium', effort: 'medium' } },
    mappings: { agy: { fast: 'gemini-3.7-flash' } },
  };
  assert.equal(resolveAgyModel({ kind: 'send', config: customCfg }), 'gemini-4-carbon-medium');
  assert.equal(
    resolveAgyModel({ kind: 'send', model: 'fast', config: customCfg }),
    'gemini-3.7-flash-medium'
  );

  const hydrogenDefaultCfg = {
    defaults: { agy: { model: 'gemini-4-hydrogen-xhigh' } },
    mappings: {},
  };
  assert.equal(
    resolveAgyModel({ kind: 'send', config: hydrogenDefaultCfg }),
    'gemini-4-hydrogen-xhigh'
  );
  assert.equal(
    resolveAgyModel({ kind: 'send', effort: 'low', config: hydrogenDefaultCfg }),
    'gemini-4-hydrogen-low'
  );

  // Custom non-family default model + --effort must NOT fall back to gemini-4-hydrogen
  const customEnterpriseCfg = {
    defaults: { agy: { model: 'custom-enterprise-model' } },
    mappings: {},
  };
  assert.equal(
    resolveAgyModel({ kind: 'send', effort: 'high', config: customEnterpriseCfg }),
    'custom-enterprise-model'
  );
  assert.equal(
    resolveAgyModel({
      kind: 'send',
      effort: 'high',
      config: { defaults: { agy: { model: 'custom-enterprise-model-medium' } }, mappings: {} },
    }),
    'custom-enterprise-model-medium'
  );
  assert.equal(
    resolveAgyModel({
      kind: 'send',
      model: 'my-org/custom-model',
      effort: 'high',
      config: emptyCfg,
    }),
    'my-org/custom-model'
  );
});

test('agy neon & helium model resolution: medium default and low|medium|high|xhigh tiers', () => {
  const emptyCfg = { defaults: {}, mappings: {} };
  const resolve = (model, effort, config = BUILTIN_CONFIG) =>
    resolveAgyModel({ kind: 'send', model, effort, config });
  for (const [shortcut, family] of [
    ['neon', 'gemini-4-neon'],
    ['helium', 'gemini-helium'],
  ]) {
    assert.equal(resolve(shortcut), `${family}-medium`);
    assert.equal(resolve(family, undefined, emptyCfg), `${family}-medium`);
    assert.equal(resolve(shortcut, 'low'), `${family}-low`);
    assert.equal(resolve(shortcut, 'high'), `${family}-high`);
    assert.equal(resolve(shortcut, 'xhigh'), `${family}-xhigh`);
    assert.equal(resolve(shortcut, 'max'), `${family}-xhigh`);
    assert.equal(resolve(`${family}-xhigh`, 'medium', emptyCfg), `${family}-medium`);
  }
  const neonDefaultCfg = { defaults: { agy: { model: 'gemini-4-neon-high' } }, mappings: {} };
  assert.equal(resolve(undefined, undefined, neonDefaultCfg), 'gemini-4-neon-high');
  assert.equal(resolve(undefined, 'low', neonDefaultCfg), 'gemini-4-neon-low');
});

test('agy invocation flags: unrestricted default vs restricted sandbox', () => {
  const rw = agyAdapter.buildInvocation({
    kind: 'send',
    prompt: 'fix bug',
    model: 'gemini-3.8-flash-low',
    timeout: '60m',
    workspace: '/repo',
    readonly: false,
  });
  assert.ok(!rw.args.includes('-p'));
  assert.equal(rw.stdinText, 'fix bug');
  assert.ok(rw.args.includes('--dangerously-skip-permissions'));
  assert.ok(!rw.args.includes('--sandbox'));
  assert.ok(!rw.args.includes('--mode'));

  const ro = agyAdapter.buildInvocation({
    kind: 'send',
    prompt: 'review diff',
    model: 'gemini-3.8-flash-low',
    timeout: '60m',
    workspace: '/repo',
    readonly: true,
    conversationId: 'conv-1',
  });
  assert.ok(!ro.args.includes('-p'));
  assert.equal(ro.stdinText, 'review diff');
  assert.ok(ro.args.includes('--mode'));
  assert.equal(ro.args[ro.args.indexOf('--mode') + 1], 'plan');
  assert.ok(ro.args.includes('--dangerously-skip-permissions'));
  assert.equal(ro.args[ro.args.indexOf('--conversation') + 1], 'conv-1');

  const askUnrestricted = agyAdapter.buildInvocation({
    kind: 'ask',
    prompt: 'ping',
    model: 'gemini-3.8-flash-low',
    timeout: '2m',
    workspace: '/repo',
  });
  assert.ok(!askUnrestricted.args.includes('-p'));
  assert.equal(askUnrestricted.stdinText, 'ping');
  assert.ok(askUnrestricted.args.includes('--dangerously-skip-permissions'));
  assert.equal(askUnrestricted.args[askUnrestricted.args.indexOf('--output-format') + 1], 'json');

  const restricted = agyAdapter.buildInvocation({
    kind: 'send',
    prompt: 'sandboxed task',
    model: 'gemini-3.8-flash-low',
    timeout: '60m',
    workspace: '/repo',
    readonly: false,
    permissions: 'restricted',
  });
  assert.equal(restricted.stdinText, 'sandboxed task');
  assert.ok(!restricted.args.includes('--dangerously-skip-permissions'));
  assert.ok(restricted.args.includes('--sandbox'));
});

test('codex forwards native max, ultra, and persistent reasoning efforts without warnings', (t) => {
  const config = { defaults: {}, mappings: {} };
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  for (const [model, effort, expectedModel] of [
    ['sol', 'max', 'gpt-6.2-sol'],
    ['sol', 'ultra', 'gpt-6.2-sol'],
    ['astra', 'persistent', 'gpt-6.3-astra'],
  ]) {
    const resolved = resolveCodexModelAndEffort({ model, effort, config });
    assert.deepEqual(resolved, { model: expectedModel, effort });
    const { args } = codexAdapter.buildInvocation({
      kind: 'send',
      prompt: 'hi',
      workspace: '/repo',
      ...resolved,
    });
    assert.deepEqual(args.slice(-5, -1), [
      '-m',
      expectedModel,
      '-c',
      `model_reasoning_effort="${effort}"`,
    ]);
  }
  const { args } = codexAdapter.buildInvocation({
    kind: 'send',
    prompt: 'follow up',
    workspace: '/repo',
    model: 'gpt-6.3-astra',
    effort: 'persistent',
    conversationId: 'thr-42',
  });
  assert.deepEqual(args.slice(0, 2), ['exec', 'resume']);
  assert.deepEqual(args.slice(-4), ['-c', 'model_reasoning_effort="persistent"', 'thr-42', '-']);
  assert.equal(stderr.mock.callCount(), 0);
  assert.throws(() => resolveCodexModelAndEffort({ model: 'sol', effort: 'bogus', config }), {
    message:
      'invalid --effort "bogus" for codex ' +
      '(expected none|minimal|low|medium|high|xhigh|max|ultra|persistent)',
  });
});

test('codex model resolution, unrestricted default, and restricted flag asymmetry', () => {
  const emptyCfg = { defaults: {}, mappings: {} };
  assert.deepEqual(resolveCodexModelAndEffort({ kind: 'send', config: emptyCfg }), {
    model: 'gpt-6.2-sol',
    effort: 'high',
  });
  assert.deepEqual(resolveCodexModelAndEffort({ kind: 'ask', config: emptyCfg }), {
    model: 'gpt-6.2-sol',
    effort: 'low',
  });
  assert.deepEqual(resolveCodexModelAndEffort({ kind: 'send', model: 'astra', config: emptyCfg }), {
    model: 'gpt-6.3-astra',
    effort: 'high',
  });
  assert.deepEqual(
    resolveCodexModelAndEffort({ kind: 'send', model: 'terra', effort: 'xhigh', config: emptyCfg }),
    {
      model: 'gpt-6.1-terra',
      effort: 'xhigh',
    }
  );
  assert.deepEqual(
    resolveCodexModelAndEffort({
      kind: 'send',
      model: 'spark',
      effort: 'minimal',
      config: emptyCfg,
    }),
    {
      model: 'gpt-5.3-codex-spark',
      effort: 'minimal',
    }
  );
  assert.deepEqual(
    resolveCodexModelAndEffort({
      kind: 'send',
      config: { defaults: { codex: { model: 'inherit', effort: 'inherit' } }, mappings: {} },
    }),
    { model: null, effort: null }
  );
  // Single-hop lookup (never recursive) and unknown IDs pass through untouched
  assert.deepEqual(
    resolveCodexModelAndEffort({
      kind: 'send',
      model: 'hop1',
      config: { defaults: {}, mappings: { codex: { hop1: 'hop2', hop2: 'gpt-6.1-terra' } } },
    }),
    { model: 'hop2', effort: 'high' }
  );
  assert.deepEqual(
    resolveCodexModelAndEffort({
      kind: 'send',
      model: 'openai/gpt-custom-preview',
      config: emptyCfg,
    }),
    { model: 'openai/gpt-custom-preview', effort: 'high' }
  );

  // Default (`permissions: "unrestricted"`) bypasses approvals/sandbox for writable & readonly
  const initialRw = codexAdapter.buildInvocation({
    kind: 'send',
    prompt: 'apply patch',
    model: 'gpt-6.2-sol',
    effort: 'high',
    workspace: '/repo',
    readonly: false,
  });
  assert.ok(initialRw.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!initialRw.args.includes('-s'));

  const initialRoUnrestricted = codexAdapter.buildInvocation({
    kind: 'send',
    prompt: 'inspect repo across caches',
    model: 'gpt-6.2-sol',
    effort: 'high',
    workspace: '/repo',
    readonly: true,
  });
  assert.ok(initialRoUnrestricted.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.equal(initialRoUnrestricted.stdinText, 'inspect repo across caches');

  // Opt-in `permissions: "restricted"` enables Seatbelt `-s` on exec and `-c sandbox_mode=...`
  // on resume
  const restrictedRw = codexAdapter.buildInvocation({
    kind: 'send',
    prompt: 'apply patch safely',
    model: 'gpt-6.2-sol',
    effort: 'high',
    workspace: '/repo',
    readonly: false,
    permissions: 'restricted',
  });
  assert.equal(restrictedRw.args[restrictedRw.args.indexOf('-s') + 1], 'workspace-write');
  assert.ok(!restrictedRw.args.includes('--dangerously-bypass-approvals-and-sandbox'));

  // Resume MUST NOT pass -C or -s (rejected by codex exec resume) in either permission mode
  const resumeUnrestricted = codexAdapter.buildInvocation({
    kind: 'send',
    prompt: 'follow up',
    model: 'gpt-6.2-sol',
    effort: 'high',
    workspace: '/repo',
    readonly: false,
    conversationId: 'thr-42',
  });
  assert.deepEqual(resumeUnrestricted.args.slice(0, 2), ['exec', 'resume']);
  assert.ok(!resumeUnrestricted.args.includes('-C'));
  assert.ok(!resumeUnrestricted.args.includes('-s'));
  assert.ok(resumeUnrestricted.args.includes('--dangerously-bypass-approvals-and-sandbox'));

  const resumeRestrictedRo = codexAdapter.buildInvocation({
    kind: 'send',
    prompt: 'follow up readonly',
    model: 'gpt-6.2-sol',
    effort: 'high',
    workspace: '/repo',
    readonly: true,
    permissions: 'restricted',
    conversationId: 'thr-42',
  });
  assert.deepEqual(resumeRestrictedRo.args.slice(0, 2), ['exec', 'resume']);
  assert.ok(!resumeRestrictedRo.args.includes('-C'));
  assert.ok(!resumeRestrictedRo.args.includes('-s'));
  assert.ok(resumeRestrictedRo.args.some((x) => x.includes('sandbox_mode="read-only"')));
  assert.equal(resumeRestrictedRo.args.at(-2), 'thr-42');
  assert.equal(resumeRestrictedRo.args.at(-1), '-');
  assert.equal(resumeRestrictedRo.cwd, '/repo');
});

test('codex stream session projects ThreadEvents and keeps last agent_message', () => {
  let seenThread = null;
  const session = codexAdapter.createStreamSession({
    onConversation: (id) => {
      seenThread = id;
    },
  });

  session.acceptEvent({ type: 'thread.started', thread_id: 'thr-abc' });
  assert.equal(seenThread, 'thr-abc');

  session.acceptEvent({
    type: 'item.completed',
    item: { id: 'msg1', type: 'agent_message', text: 'Let me check files first.' },
  });
  session.acceptEvent({
    type: 'item.completed',
    item: {
      id: 'cmd1',
      type: 'command_execution',
      command: 'rg foo',
      aggregated_output: 'bar.js:1:foo',
      exit_code: 0,
      status: 'completed',
    },
  });
  session.acceptEvent({
    type: 'item.completed',
    item: { id: 'msg2', type: 'agent_message', text: 'Status: DONE\nFound foo in bar.js.' },
  });
  session.acceptEvent({
    type: 'turn.completed',
    usage: {
      input_tokens: 50,
      cached_input_tokens: 10,
      output_tokens: 20,
      reasoning_output_tokens: 5,
    },
  });

  const snap = session.snapshot();
  assert.equal(snap.recent_activities.length, 1);
  assert.equal(snap.recent_activities[0].tool, 'command_execution');
  assert.equal(snap.latest_text.text, 'Status: DONE\nFound foo in bar.js.');

  const fin = session.finalize(0);
  assert.equal(fin.payload.conversation_id, 'thr-abc');
  assert.equal(fin.payload.response, 'Status: DONE\nFound foo in bar.js.');
});

test('codex stream recovers from transient errors on turn.completed with exit 0', () => {
  const session = codexAdapter.createStreamSession();
  session.acceptEvent({ type: 'thread.started', thread_id: 'thr-rec' });
  session.acceptEvent({
    type: 'error',
    message: 'Reconnecting... 2/5 (stream disconnected before completion: unexpected EOF)',
  });
  session.acceptEvent({
    type: 'error',
    message: 'Reconnecting... 3/5 (stream disconnected before completion: unexpected EOF)',
  });
  session.acceptEvent({
    type: 'item.completed',
    item: { id: 'msg1', type: 'agent_message', text: 'Status: DONE after reconnect.' },
  });
  session.acceptEvent({
    type: 'turn.completed',
    usage: { input_tokens: 100, output_tokens: 20 },
  });

  assert.equal(session.snapshot().warnings.length, 2);
  const fin = session.finalize(0);
  assert.equal(fin.streamFailure, null);
  assert.equal(fin.payload?.conversation_id, 'thr-rec');
  assert.equal(fin.payload?.response, 'Status: DONE after reconnect.');
  assert.equal(fin.native.stream_error, undefined);
  assert.equal(fin.native.recovered_stream_errors?.length, 2);
  // Finalize must remain idempotent across repeated calls.
  assert.deepEqual(session.finalize(0), fin);

  const fg = codexAdapter.parseForegroundOutput({
    exitCode: 0,
    stderr: '',
    stdout: [
      JSON.stringify({ type: 'thread.started', thread_id: 'thr-fg' }),
      JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5 (tls unexpected eof)' }),
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'm1', type: 'agent_message', text: 'Foreground recovered reply' },
      }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }),
    ].join('\n'),
  });
  assert.equal(fg.response, 'Foreground recovered reply');
  assert.equal(fg.conversationId, 'thr-fg');
  assert.equal(fg.native.recovered_stream_errors?.length, 1);
});

test('codex stream fails on non-zero exit, turn.failed, late or unrecovered errors', () => {
  // Completed turn with natural non-zero exit must fail (stream + foreground).
  const badExit = codexAdapter.createStreamSession();
  badExit.acceptEvent({ type: 'error', message: 'Reconnecting... 1/5 (drop)' });
  badExit.acceptEvent({
    type: 'item.completed',
    item: { id: 'm1', type: 'agent_message', text: 'Reply before crash' },
  });
  badExit.acceptEvent({ type: 'turn.completed' });
  const badExitFin = badExit.finalize(1);
  assert.equal(badExitFin.payload, null);
  assert.match(badExitFin.streamFailure, /Reconnecting\.\.\. 1\/5/);
  assert.equal(badExitFin.native.recovered_stream_errors, undefined);
  assert.throws(
    () =>
      codexAdapter.parseForegroundOutput({
        exitCode: 1,
        stderr: '',
        stdout: [
          JSON.stringify({
            type: 'item.completed',
            item: { id: 'm1', type: 'agent_message', text: 'Done' },
          }),
          JSON.stringify({ type: 'turn.completed' }),
        ].join('\n'),
      }),
    /exited with code 1/
  );

  // Mid-stream error with partial agent_message but no turn.completed must fail even at exit 0.
  const partial = codexAdapter.createStreamSession();
  partial.acceptEvent({ type: 'error', message: 'Reconnecting... 5/5 (disconnected)' });
  partial.acceptEvent({
    type: 'item.completed',
    item: { id: 'm1', type: 'agent_message', text: 'Partial reply' },
  });
  assert.equal(partial.finalize(0).payload, null);
  assert.match(partial.finalize(0).streamFailure, /Reconnecting\.\.\. 5\/5/);

  // Sticky turn.failed must not be clobbered by subsequent errors; blank reason falls back.
  const stickyFail = codexAdapter.createStreamSession();
  stickyFail.acceptEvent({ type: 'turn.failed', error: { message: 'quota gone' } });
  stickyFail.acceptEvent({ type: 'error', message: 'Reconnecting... 1/5 (drop)' });
  assert.equal(stickyFail.finalize(1).streamFailure, 'quota gone');

  const blankFail = codexAdapter.createStreamSession();
  blankFail.acceptEvent({ type: 'error', message: 'auth denied' });
  blankFail.acceptEvent({ type: 'turn.failed', error: { message: '   ' } });
  assert.equal(blankFail.finalize(1).streamFailure, 'auth denied');

  // Error arriving after turn.completed must fail (no subsequent completion proof).
  const postComplete = codexAdapter.createStreamSession();
  postComplete.acceptEvent({
    type: 'item.completed',
    item: { id: 'm1', type: 'agent_message', text: 'Done' },
  });
  postComplete.acceptEvent({ type: 'turn.completed' });
  postComplete.acceptEvent({ type: 'error', message: 'late transport error' });
  assert.equal(postComplete.finalize(0).payload, null);
  assert.equal(postComplete.finalize(0).streamFailure, 'late transport error');

  // Unexpected second turn.started invalidates prior completion.
  const secondTurn = codexAdapter.createStreamSession();
  secondTurn.acceptEvent({
    type: 'item.completed',
    item: { id: 'm1', type: 'agent_message', text: 'Turn 1' },
  });
  secondTurn.acceptEvent({ type: 'turn.completed' });
  secondTurn.acceptEvent({ type: 'turn.started' });
  secondTurn.acceptEvent({ type: 'error', message: ['non-string'] });
  assert.equal(secondTurn.finalize(0).payload, null);
  assert.equal(secondTurn.finalize(0).streamFailure, 'Codex stream error.');

  // Signal termination (exitCode === null) preserves completed payload for worker hard_timeout
  // policy while suppressing recovered_stream_errors.
  const sigCleanup = codexAdapter.createStreamSession();
  sigCleanup.acceptEvent({ type: 'error', message: 'Reconnecting... 1/5 (drop)' });
  sigCleanup.acceptEvent({
    type: 'item.completed',
    item: { id: 'm1', type: 'agent_message', text: 'Completed before cleanup timeout' },
  });
  sigCleanup.acceptEvent({ type: 'turn.completed' });
  const sigFin = sigCleanup.finalize(null);
  assert.equal(sigFin.streamFailure, null);
  assert.equal(sigFin.payload?.response, 'Completed before cleanup timeout');
  assert.equal(sigFin.native.recovered_stream_errors, undefined);
});

test('codex stream bounds recovered_stream_errors so terminal observe keeps collection', () => {
  const session = codexAdapter.createStreamSession();
  session.acceptEvent({ type: 'thread.started', thread_id: 'thr-many' });
  for (let i = 1; i <= 160; i += 1) {
    session.acceptEvent({
      type: 'error',
      message: `Reconnecting... ${i}/160 (${'x'.repeat(400)})`,
    });
  }
  session.acceptEvent({
    type: 'item.completed',
    item: { id: 'm1', type: 'agent_message', text: 'Recovered after many retries.' },
  });
  session.acceptEvent({ type: 'turn.completed' });

  const fin = session.finalize(0);
  assert.equal(fin.streamFailure, null);
  assert.equal(fin.native.recovered_stream_errors.length, 5);
  for (const entry of fin.native.recovered_stream_errors) {
    assert.ok(Buffer.byteLength(entry, 'utf8') <= 256);
  }
  const obs = boundSnapshot({
    job_id: 'codex-123',
    target: 'codex',
    status: 'done',
    native: fin.native,
    collection: { command: 'cospan result codex-123', instruction: 'Read result.' },
  });
  assert.ok(bytes(obs) <= 8192);
  assert.equal(obs.collection?.command, 'cospan result codex-123');
});
