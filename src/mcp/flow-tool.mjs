export const FLOW_MCP_TOOL = {
  name: 'cospan_flow',
  description:
    'Launch a detached `cospan-flow` programmable multi-agent `.mjs` workflow ' +
    '(`<workspace>/.cospan/flows/<name>/flow.mjs`, `~/.cospan/flows/<name>/flow.mjs`, ' +
    'single-file `<name>.mjs`, or explicit `.mjs`/directory path), list flows (`list: true`), ' +
    'inspect a flow\'s caller guidance & declared params (`info: "<name>"`), ' +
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
      info: {
        type: 'string',
        description: 'Flow name or path to inspect its description, guidance, and declared params.',
      },
      params: {
        type: 'object',
        additionalProperties: { type: 'string' },
        description: 'Optional key/value parameters passed to the flow (mapped to `--param k=v`).',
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
          'Omit to use cospan configured permissions (default "unrestricted"); ' +
          'true forces `--restricted` across spawned child harness executions; ' +
          'false explicitly forces `--unrestricted`, overriding configured permissions.',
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
  if (
    !id ||
    args.flow ||
    args.list ||
    args.info ||
    args.trace ||
    args.params !== undefined ||
    args.restricted !== undefined
  ) {
    return null;
  }
  const cliArgs = ['flow', 'continue', '--json'];
  if (args.prompt !== undefined && args.prompt !== null && String(args.prompt).trim() !== '') {
    cliArgs.push('--stdin');
  }
  if (args.timeout !== undefined && args.timeout !== null && String(args.timeout).trim() !== '') {
    cliArgs.push('--timeout', String(args.timeout));
  }
  if (args.extra_rounds !== undefined && args.extra_rounds !== null) {
    cliArgs.push('--extra-rounds', String(args.extra_rounds));
  }
  return [...cliArgs, '--', id];
}

function flowError(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

const MCP_PARAM_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;

function appendFlowParamArgs(cliArgs, params) {
  if (params === undefined || params === null) return null;
  if (typeof params !== 'object' || Array.isArray(params)) {
    return 'cospan_flow: `params` must be a plain key/value object.';
  }
  for (const [key, val] of Object.entries(params)) {
    if (!MCP_PARAM_KEY_RE.test(key)) {
      return `cospan_flow: invalid param key "${key}" (allowed: letters, digits, "_", ".", "-").`;
    }
    if (val !== null && val !== undefined && typeof val === 'object') {
      return `cospan_flow: param "${key}" value must be a string, number, or boolean.`;
    }
    cliArgs.push('--param', `${key}=${String(val ?? '')}`);
  }
  return null;
}

function buildFlowRunArgs(args, flowSpec) {
  const cliArgs = ['flow', 'run', '--stdin', '--json'];
  const paramErr = appendFlowParamArgs(cliArgs, args.params);
  if (paramErr) return { error: paramErr };
  if (args.restricted === true) cliArgs.push('--restricted');
  else if (args.restricted === false) cliArgs.push('--unrestricted');
  if (args.timeout) cliArgs.push('--timeout', String(args.timeout));
  return { cliArgs: [...cliArgs, '--', flowSpec] };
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
    if (!cliArgs) return flowError('Pass continue with only prompt, extra_rounds or timeout.');
    return launch(cliArgs);
  }
  if (args.extra_rounds !== undefined && args.extra_rounds !== null) {
    return flowError('extra_rounds requires continue.');
  }
  if (args.list) {
    const res = await runCliAsync(cospanBin, ['flow', 'list', '--json'], { cwd, env });
    return formatTextOutcome(res, res.exitCode !== 0);
  }
  if (args.info) {
    const infoSpec = String(args.info).trim();
    if (!infoSpec || infoSpec.startsWith('-')) {
      return flowError(`cospan_flow: invalid info specifier "${infoSpec}".`);
    }
    const res = await runCliAsync(cospanBin, ['flow', 'info', '--json', '--', infoSpec], {
      cwd,
      env,
    });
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
  if (!flowSpec) {
    return flowError('cospan_flow requires `flow`, `continue`, `list`, `info` or `trace`.');
  }
  if (flowSpec.startsWith('-')) {
    return flowError(`cospan_flow: invalid flow specifier "${flowSpec}".`);
  }
  const built = buildFlowRunArgs(args, flowSpec);
  if (built.error) return flowError(built.error);
  return launch(built.cliArgs);
}
