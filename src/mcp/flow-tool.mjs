export const FLOW_MCP_TOOL = {
  name: 'cospan_flow',
  description:
    'Launch a detached `cospan-flow` programmable multi-agent `.mjs` workflow ' +
    '(`<workspace>/.cospan/flows/<name>/flow.mjs`, `~/.cospan/flows/<name>/flow.mjs`, ' +
    'single-file `<name>.mjs`, or explicit `.mjs`/directory path), list flows (`list: true`), ' +
    'resume under the same ID (`continue: "<flow-id>"`), or inspect a run trace ' +
    '(`trace: "<flow-id>"`). Returns `job_id` (`flow-xxxx`); ' +
    'collect with `cospan_wait`, peek with `cospan_observe`, or abort with `cospan_cancel`.',
  inputSchema: {
    type: 'object',
    properties: {
      cwd: {
        type: 'string',
        description: 'Absolute path to the workspace/repository directory.',
      },
      flow: {
        type: 'string',
        description: 'Flow preset name (e.g. "dev") or path to a `.mjs` flow file or directory.',
      },
      continue: {
        type: 'string',
        description: 'Resume a halted or failed flow by ID, reusing completed steps.',
      },
      from: {
        type: 'string',
        description: 'With continue, rerun from this stage. Required after flow source changes.',
      },
      extra_rounds: {
        type: 'integer',
        minimum: 1,
        description: 'With continue, grant this many additional refinement rounds.',
      },
      prompt: {
        type: 'string',
        description: 'Task instructions, or optional adjudication for a resumed step.',
      },
      list: {
        type: 'boolean',
        description: 'Set true to list discovered workspace and global flows instead of running.',
      },
      trace: {
        type: 'string',
        description: 'Flow ID (`flow-xxxx`) to inspect its stage profile / Mermaid trace.',
      },
      markdown: {
        type: 'boolean',
        description: 'With `trace`, return a PR-ready Markdown report with Mermaid loop diagram.',
      },
      timeout: {
        type: 'string',
        description: 'Optional flow hard limit up to "120m" (default "120m").',
      },
      restricted: {
        type: 'boolean',
        description:
          'Set true to propagate restricted target permissions (`--restricted`) across all ' +
          'spawned child harness executions; false/omitted uses cospan config default ' +
          '("unrestricted").',
      },
    },
    required: ['cwd'],
  },
};

function hasValidFlowLaunchId(stdout) {
  try {
    const parsed = JSON.parse(String(stdout || '').trim());
    if (!parsed || typeof parsed !== 'object') return false;
    const jobId = typeof parsed.job_id === 'string' && parsed.job_id.trim();
    const flowId = typeof parsed.flow_id === 'string' && parsed.flow_id.trim();
    return Boolean(jobId || flowId);
  } catch {
    return false;
  }
}

function continuationArgs(args) {
  const id = String(args.continue || '').trim();
  if (!id || args.flow || args.list || args.trace || args.restricted !== undefined) return null;
  const cliArgs = ['flow', 'continue', '--json'];
  if (args.prompt !== undefined) cliArgs.push('--stdin');
  if (args.timeout !== undefined) cliArgs.push('--timeout', String(args.timeout));
  if (args.from !== undefined) cliArgs.push('--from', String(args.from));
  if (args.extra_rounds !== undefined) cliArgs.push('--extra-rounds', String(args.extra_rounds));
  return [...cliArgs, '--', id];
}

function flowError(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

export async function runFlowMcpTool(runCliAsync, formatTextOutcome, cospanBin, args, cwd, env) {
  const launch = async (cliArgs) => {
    const res = await runCliAsync(cospanBin, cliArgs, {
      cwd,
      env,
      stdinText: String(args.prompt ?? ''),
    });
    return formatTextOutcome(res, res.exitCode !== 0 || !hasValidFlowLaunchId(res.stdout));
  };
  if (args.continue !== undefined) {
    const cliArgs = continuationArgs(args);
    if (!cliArgs)
      return flowError('Pass continue with only prompt, from, extra_rounds or timeout.');
    return launch(cliArgs);
  }
  if (args.from !== undefined || args.extra_rounds !== undefined) {
    return flowError('from and extra_rounds require continue.');
  }
  if (args.list) {
    const res = await runCliAsync(cospanBin, ['flow', 'list', '--json'], { cwd, env });
    return formatTextOutcome(res, res.exitCode !== 0);
  }
  if (args.trace) {
    const fmt = args.markdown ? '--markdown' : '--json';
    const res = await runCliAsync(cospanBin, ['flow', 'trace', String(args.trace), fmt], {
      cwd,
      env,
    });
    return formatTextOutcome(res, res.exitCode !== 0);
  }
  const flowSpec = String(args.flow || '').trim();
  if (!flowSpec) return flowError('cospan_flow requires `flow`, `continue`, `list` or `trace`.');
  if (flowSpec.startsWith('-'))
    return flowError(`cospan_flow: invalid flow specifier "${flowSpec}".`);
  const cliArgs = ['flow', 'run', '--stdin', '--json'];
  if (args.restricted === true) cliArgs.push('--restricted');
  else if (args.restricted === false) cliArgs.push('--unrestricted');
  if (args.timeout) cliArgs.push('--timeout', String(args.timeout));
  return launch([...cliArgs, '--', flowSpec]);
}
