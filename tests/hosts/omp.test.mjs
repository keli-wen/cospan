import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import omp from '../../src/hosts/adapters/omp/index.mjs';
import { lookupJob, updateJob } from '../../src/runtime/jobs/store.mjs';
import { callTool } from '../../src/mcp/tools.mjs';
import { COSPAN_BIN, FAKE_FILES } from '../helpers/paths.mjs';
import { runCospanInHome, withTempWorkspace } from '../helpers/sidebar.mjs';

// Exercise the actual detached CLI, job files and harnesses, without an omp/model dependency.
function harness(cwd, entries = [], session = 'session-a') {
  const agents = [],
    notices = [],
    hooks = {},
    commands = {};
  const ctx = {
    cwd,
    sessionManager: { getSessionId: () => session, getBranch: () => entries },
    ui: { notify: (message) => notices.push(message) },
    async startAgent(spec, run) {
      const messages = [],
        activity = [];
      const agent = { id: spec.name, spec, messages, activity };
      const start = (fn) => {
        const controller = new AbortController();
        let shutdown = false;
        agent.abort = (exiting) => {
          shutdown = exiting;
          controller.abort();
        };
        agent.result = fn({
          id: spec.name,
          signal: controller.signal,
          isShutdown: () => shutdown,
          setActivity: (s) => activity.push(s),
          append: (m) => messages.push(...[m].flat()),
        });
        agent.result.catch(() => {});
        return agent.result;
      };
      agents.push(agent);
      start(run);
      agent.follow = (text) => start((turn) => spec.onFollowUp({ text }, turn));
      return agent;
    },
  };
  omp({
    on: (event, handler) => {
      hooks[event] = handler;
    },
    registerCommand: (name, command) => {
      commands[name] = command.handler;
    },
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
  });
  return {
    agents,
    notices,
    ctx,
    entries,
    emit: (name, event = {}) => hooks[name](event, ctx),
    command: (args) => commands.cospan(args, ctx),
    receive: (text, command = 'cospan send --to agy --stdin') =>
      hooks.tool_result(
        {
          toolName: 'bash',
          input: { command },
          content: [{ type: 'text', text }],
        },
        ctx
      ),
  };
}

const fakeBins = Object.fromEntries(
  Object.entries(FAKE_FILES).map(([id, file]) => [`${id.toUpperCase()}_BIN`, file])
);

function receiptForJob(id) {
  return JSON.stringify({
    job_id: id,
    target: id.split('-')[0],
    status: 'running',
    permissions: 'restricted',
  });
}

function send(repo, home, target, env = {}) {
  const result = runCospanInHome(
    ['send', '--to', target, '--prompt', 'Check README', '--raw', '--restricted', '--json'],
    { cwd: repo, home, env: { ...fakeBins, ...env } }
  );
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout).job_id;
}

async function until(condition) {
  const deadline = Date.now() + 8000;
  while (!condition() && Date.now() < deadline) await delay(25);
  assert.ok(condition(), 'condition was not met');
}

test('a receipt attaches once; Skills collect text and Hub resumes the same worker', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const old = process.env.AGY_BIN;
    process.env.AGY_BIN = FAKE_FILES.agy;
    const release = path.join(home, 'release');
    const ui = harness(repo);
    const id = send(repo, home, 'agy', { FAKE_AGY_POST_INIT_WAIT_FILE: release });
    try {
      const receipt = `Job ${id} started (target=agy).\nCollect with: cospan wait ${id}`;
      await Promise.all([ui.receive(receipt), ui.receive(receipt)]);
      assert.equal(ui.agents.length, 1);
      const [agent] = ui.agents;
      assert.equal(agent.spec.task, 'Check README');
      fs.writeFileSync(release, 'go');
      assert.doesNotMatch(await agent.result, /prompt_echo/);
      assert.equal(agent.activity.at(-1), '');
      const tools = agent.messages.filter((m) => m.role === 'toolResult');
      assert.deepEqual(
        tools.map((m) => m.toolName),
        ['read_file']
      );
      assert.equal(agent.messages[0].content[0].arguments.path, 'README.md');
      assert.equal(agent.messages.at(-1).usage.totalTokens, 75);
      assert.match(agent.messages.at(-1).content[0].text, /resumed=false/);
      const response = await agent.follow('follow-up; echo $HOME');
      assert.match(response, /resumed=true/);
      assert.match(response, /sandbox=true/);
      assert.match(response, /prompt_echo=follow-up; echo \$HOME/);
      const next = lookupJob(null, repo).job;
      assert.equal(next.continued_from, id);
      assert.equal(next.caller_session_id, 'session-a');
      assert.equal(next.caller_host, 'omp');
      await ui.receive(receiptForJob(next.id), 'cospan continue --json');
      assert.equal(ui.agents.length, 1);
    } finally {
      if (old === undefined) delete process.env.AGY_BIN;
      else process.env.AGY_BIN = old;
      fs.writeFileSync(release, 'go');
      runCospanInHome(['wait', id, '--timeout', '8s'], { cwd: repo, home });
    }
  }));

test('MCP tool receipts mirror the requested workspace and never copy a read tool body', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(home);
    for (const target of ['codex', 'claude', 'dsh', 'grok']) {
      const input = { cwd: repo, to: target, prompt: 'Inspect README', raw: true };
      const result = await callTool(COSPAN_BIN, 'cospan_send', input, {
        env: {
          ...fakeBins,
          COSPAN_CONFIG_DIR: home,
          COSPAN_CALLER_SESSION_ID: '',
          ANTIGRAVITY_CONVERSATION_ID: '',
        },
      });
      assert.ok(!result.isError, result.content[0].text);
      const event = { toolName: 'mcp__cospan_cospan_send', input, ...result };
      await ui.emit('tool_result', event);
      const agent = ui.agents.at(-1);
      assert.equal(agent.spec.agent, `cospan:${target}`);
      await agent.result;
      assert.match(agent.messages.at(-1).content[0].text, /Inspect README/);
      if (target === 'claude') {
        assert.doesNotMatch(JSON.stringify(agent.messages), /# temp repo/);
        assert.equal(agent.messages.at(-1).usage.totalTokens, 115);
      }
      if (target === 'codex') {
        assert.equal(agent.messages[0].content[0].arguments.command, 'git status --short');
        assert.match(agent.messages[1].content[0].text, /clean/);
        assert.equal(agent.messages.at(-1).usage.totalTokens, 130);
      }
    }
  }));

test('shutdown detaches, a different session cannot adopt, user stop cancels the real job', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const id = send(repo, home, 'agy', {
      FAKE_AGY_DELAY_MS: '10000',
      COSPAN_CALLER_SESSION_ID: 'session-a',
    });
    try {
      const receipt = receiptForJob(id);
      await ui.receive(receipt, 'cospan wait previous');
      assert.equal(ui.agents.length, 0);
      await ui.receive(receipt);
      await until(() => ui.agents[0].messages.some((m) => m.role === 'toolResult'));
      ui.agents[0].abort(true);
      await assert.rejects(ui.agents[0].result, { name: 'AbortError' });
      assert.equal(lookupJob(id, repo).job.status, 'running');
      const other = harness(repo, ui.entries, 'session-b');
      await other.emit('session_start');
      await other.receive(receipt);
      assert.equal(other.agents.length, 0);
      const resumed = harness(repo, ui.entries);
      await resumed.emit('session_start');
      await resumed.emit('session_switch');
      await resumed.command(`attach ${id}`);
      assert.equal(resumed.agents.length, 1);
      resumed.agents[0].abort(false);
      await assert.rejects(resumed.agents[0].result, { name: 'AbortError' });
      assert.equal(lookupJob(id, repo).job.status, 'canceled');
      const reopened = harness(repo, ui.entries);
      await reopened.emit('session_start');
      assert.equal(reopened.agents.length, 0);
    } finally {
      runCospanInHome(['cancel', id], { cwd: repo, home });
    }
  }));

test('attachment surfaces worker errors and never restarts the task', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const id = send(repo, home, 'agy', { FAKE_AGY_FAIL: '1' });
    await ui.command(`attach ${id}`);
    await assert.rejects(ui.agents[0].result, /error/);
    assert.match(ui.agents[0].messages.at(-1).content[0].text, /Quota exhausted/);
    assert.equal(lookupJob(null, repo).job.id, id);
  }));

test('a detached flow is one non-resumable card with stage outcomes', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const file = path.join(repo, 'review.mjs');
    fs.writeFileSync(
      file,
      `export default async ({trace}) => {
      trace.record({ stage: 'review', status: 'done', role: 'reviewer', target: 'agy' });
      trace.record({ stage: 'deploy', status: 'running', target: 'agy' });
      return 'Reviewed';
    };`
    );
    const launch = runCospanInHome(['flow', file, '--prompt', 'Check'], {
      cwd: repo,
      home,
    });
    assert.equal(launch.code, 0, launch.stderr);
    await ui.receive(launch.stdout, 'cospan flow review.mjs --prompt Check');
    const [flow] = ui.agents;
    assert.equal(flow.spec.onFollowUp, undefined);
    await flow.result;
    assert.match(flow.messages[0].content[0].name, /review/);
    const calls = flow.messages.filter((m) => m.content[0].type === 'toolCall');
    const results = flow.messages.filter((m) => m.role === 'toolResult');
    assert.deepEqual(
      calls.map((m) => m.content[0].name),
      ['review:reviewer', 'deploy']
    );
    assert.deepEqual(
      results.map((m) => m.toolCallId),
      calls.map((m) => m.content[0].id)
    );
    assert.deepEqual(
      results.map((m) => m.isError),
      [false, true]
    );
    assert.match(results[1].content[0].text, /without a result/);
    assert.match(flow.messages.at(-1).content[0].text, /Reviewed/);
  }));

test('Bash-hosted MCP picks up every launch once and ignores unrelated JSON output', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const ids = [send(repo, home, 'agy'), send(repo, home, 'codex')];
    const receipts = ids.map(receiptForJob);
    const output = receipts.join('\n');
    await ui.receive(output, 'cat captured-output');
    assert.equal(ui.agents.length, 0);
    await ui.receive(output, 'mcp__cospan_cospan_send -j "$request"');
    assert.deepEqual(
      ui.agents.map((agent) => agent.spec.agent),
      ['cospan:agy', 'cospan:codex']
    );
    const results = await Promise.all(ui.agents.map((agent) => agent.result));
    for (const text of results) {
      assert.match(text, /history:\/\//);
      assert.doesNotMatch(text, /prompt_echo/);
    }
  }));

test('Skill dispatch uses the Cospan receipt and cwd from a mixed omp Bash call', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(home);
    const id = send(repo, home, 'agy');
    const unrelated = send(repo, home, 'codex');
    runCospanInHome(['wait', unrelated, '--timeout', '8s'], { cwd: repo, home });
    const command = (tool, job) => ({
      tool: `mcp__${tool}`,
      args: { cwd: repo },
      exitCode: 0,
      inner: {
        mcpToolName: tool,
        rawContent: [{ type: 'text', text: receiptForJob(job) }],
        isError: false,
      },
    });
    const search = command('memory_search', unrelated);
    const launch = command('cospan_send', id);
    await ui.emit('tool_result', {
      toolName: 'bash',
      input: { command: 'mcp__memory_search fastfetch; mcp__cospan_send . agy fastfetch' },
      details: { toolCommands: [search, launch] },
      content: [...search.inner.rawContent, ...launch.inner.rawContent],
    });
    assert.deepEqual(
      ui.agents.map((agent) => agent.spec.agent),
      ['cospan:agy']
    );
    assert.ok((await ui.agents[0].result).includes(id));
    const local = harness(repo);
    await local.receive(launch.inner.rawContent[0].text, 'mcp__cospan_send . agy fastfetch');
    assert.equal(local.agents.length, 1);
    await local.agents[0].result;
  }));

test('mixed Bash output adopts successful launches, not observation packets', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(home);
    const prior = send(repo, home, 'agy');
    runCospanInHome(['wait', prior, '--timeout', '8s'], { cwd: repo, home });
    const seen = runCospanInHome(['observe', prior], { cwd: repo, home });
    const first = send(repo, home, 'agy');
    const second = send(repo, home, 'codex');
    const mixed = `${seen.stdout}\n${receiptForJob(first)}\n${receiptForJob(second)}`;
    await ui.emit('tool_result', {
      toolName: 'bash',
      input: { command: `cd "${repo}" && cospan observe ${prior}; cospan send --json; false` },
      isError: true,
      details: {
        toolCommands: [
          {
            args: { cwd: repo },
            inner: {
              mcpToolName: 'cospan_send',
              rawContent: [{ type: 'text', text: receiptForJob(first) }],
            },
          },
        ],
      },
      content: [{ type: 'text', text: mixed }],
    });
    const results = await Promise.all(ui.agents.map((agent) => agent.result));
    assert.deepEqual(
      results.map((result) => result.split(' ')[1]),
      [`${first}:`, `${second}:`]
    );
  }));

test('a failed worker reports its error without persisting read results or diagnostics', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const id = send(repo, home, 'claude', { FAKE_CLAUDE_FAIL: '1' });
    await ui.command(`attach ${id}`);
    const [agent] = ui.agents;
    await assert.rejects(agent.result, /error/);
    assert.match(agent.messages.at(-1).content[0].text, /Simulated claude stream failure/);
    assert.doesNotMatch(JSON.stringify(agent.messages), /# temp repo|last_snapshot/);
  }));

test('a failed stop stays recoverable and shows the cancellation reason', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const id = send(repo, home, 'agy', { FAKE_AGY_DELAY_MS: '15000' });
    const { job, root } = lookupJob(id, repo);
    try {
      await ui.command(`attach ${id}`);
      await until(() => ui.agents[0].messages.length > 0);
      updateJob(id, { spec_file: null }, root);
      ui.agents[0].abort(false);
      await assert.rejects(ui.agents[0].result, /cancellation channel/);
      assert.match(ui.notices.at(-1), /cancellation channel/);
      updateJob(id, { spec_file: job.spec_file }, root);
      await ui.command(`attach ${id}`);
      assert.equal(ui.agents.length, 2);
      ui.agents[1].abort(false);
      await assert.rejects(ui.agents[1].result, { name: 'AbortError' });
      assert.equal(lookupJob(id, repo).job.status, 'canceled');
    } finally {
      updateJob(id, { spec_file: job.spec_file }, root);
      runCospanInHome(['cancel', id], { cwd: repo, home });
    }
  }));

test('failed Hub registration names the already launched job and allows reattachment', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const start = ui.ctx.startAgent;
    const id = send(repo, home, 'agy');
    runCospanInHome(['wait', id, '--timeout', '8s'], { cwd: repo, home });
    ui.ctx.startAgent = async () => {
      throw new Error('Hub full');
    };
    await assert.rejects(ui.command(`attach ${id}`), (error) => {
      assert.match(error.message, /Hub full/);
      assert.ok(error.message.includes(`/cospan attach ${id}`));
      return true;
    });
    const reopened = harness(repo, ui.entries);
    await reopened.emit('session_start');
    await reopened.emit('session_switch');
    assert.equal(reopened.agents.length, 0);
    ui.ctx.startAgent = start;
    await ui.command(`attach ${id}`);
    assert.match(await ui.agents[0].result, /resumed=false/);
  }));

test('a completed job cannot become pending when registration resolves after its report', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const id = send(repo, home, 'agy');
    const start = ui.ctx.startAgent;
    ui.ctx.startAgent = async (...args) => {
      const agent = await start(...args);
      await agent.result;
      return agent;
    };
    await ui.command(`attach ${id}`);
    const reopened = harness(repo, ui.entries);
    await reopened.emit('session_start');
    assert.equal(reopened.agents.length, 0);
  }));

test('replaying batched Claude tools retains every call beyond the five-item snapshot', () =>
  withTempWorkspace(async ({ repo, home }) => {
    const ui = harness(repo);
    const id = send(repo, home, 'claude');
    runCospanInHome(['wait', id, '--timeout', '8s'], { cwd: repo, home });
    const paths = Array.from({ length: 6 }, (_, i) => `file-${i}`);
    const batch = [
      {
        type: 'assistant',
        message: {
          content: paths.map((name) => ({
            type: 'tool_use',
            id: name,
            name: 'Read',
            input: { file_path: name },
          })),
        },
      },
      {
        type: 'user',
        message: {
          content: paths.map((name) => ({
            type: 'tool_result',
            tool_use_id: name,
            content: 'private file',
          })),
        },
      },
    ];
    fs.writeFileSync(
      lookupJob(id, repo).job.events_file,
      batch.map((e) => JSON.stringify(e)).join('\n')
    );
    await ui.command(`attach ${id}`);
    const [agent] = ui.agents;
    await agent.result;
    const calls = agent.messages.filter((m) => m.content[0].type === 'toolCall');
    assert.deepEqual(
      calls.map((m) => m.content[0].arguments.path),
      paths
    );
    const results = agent.messages.filter((m) => m.role === 'toolResult');
    assert.deepEqual(
      results.map((m) => m.toolCallId),
      calls.map((m) => m.content[0].id)
    );
  }));
