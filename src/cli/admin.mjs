import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { checkAllInstalledContracts } from '../runtime/targets/contract-check.mjs';
import { getHarness, listActiveTargetIds } from '../runtime/harnesses/index.mjs';
import { runInstall } from '../hosts/install/installer.mjs';
import { excerpt } from '../runtime/observation.mjs';
import { buildSpawnCommand, discoverAllTargets } from '../runtime/targets/registry.mjs';
import {
  buildTargetEnv,
  inspectProxyEnv,
  LOOPBACK_NO_PROXY_HOSTS,
} from '../runtime/targets/spawn-env.mjs';
import {
  cospanHomeDir,
  globalConfigFilePath,
  loadEffectiveConfig,
  loadGlobalTargetEnv,
  resolveEffectivePermissions,
  trajectoryConfigFilePath,
  workspaceTrajectoryDir,
  writeConfigTemplate,
} from '../runtime/targets/config.mjs';
import { COSPAN_BIN_PATH, IS_NPM_INSTALL } from '../runtime/targets/package-bin.mjs';
import { die } from '../runtime/jobs/contract.mjs';
import { repoRoot } from '../runtime/jobs/store.mjs';
import {
  checkForUpdate,
  detectStaleConfigOverrides,
  formatUpdateStatusLine,
} from './update-check.mjs';

function pingTarget(targetId, binary, config) {
  const adapter = getHarness(targetId);
  const resolvedCfg = adapter.resolveConfig({ kind: 'ask', config });
  const workspace = repoRoot();
  const permissions = resolveEffectivePermissions(config, targetId);
  const inv = adapter.buildInvocation({
    kind: 'ask',
    prompt: 'Reply with the exact word OK and nothing else.',
    model: resolvedCfg.model,
    effort: resolvedCfg.effort,
    timeout: '45s',
    workspace,
    readonly: true,
    permissions,
  });
  const spawnCmd = buildSpawnCommand(binary, inv.args);
  const envOptions = loadGlobalTargetEnv(targetId);
  const values = Object.values(envOptions)
    .flatMap((vars) => Object.values(vars || {}))
    .filter((value) => value?.length >= 4);
  // A target may log either a literal value or its JSON string representation.
  const forms = new Set(values.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]));
  const matches = [...forms].sort((a, b) => b.length - a.length);
  function redact(text) {
    // Inspect optional and nested JSON escapes before a shorter literal (e.g. the proxy host)
    // can break the match for the full credential-bearing URL.
    if (matches.length && /\\(?:\/|u[0-9a-fA-F]{4}|\\["\\/bfnrtu])/.test(text)) {
      const decoded = text.replace(/\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (escape) =>
        JSON.parse(`"${escape}"`)
      );
      if (matches.some((value) => decoded.includes(value))) return '[REDACTED]';
    }
    for (const value of matches) text = text.replaceAll(value, '[REDACTED]');
    return text;
  }
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(spawnCmd.cmd, spawnCmd.args, {
      cwd: inv.cwd || workspace,
      env: buildTargetEnv(process.env, null, process.platform, envOptions),
      windowsHide: true,
      windowsVerbatimArguments: Boolean(spawnCmd.windowsVerbatimArguments),
      stdio: [inv.stdinText !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve({ ok: false, latency_ms: Date.now() - t0, error: 'ping timed out after 45s' });
    }, 45000);
    if (inv.stdinText !== null && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(inv.stdinText, 'utf8');
    }
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        latency_ms: Date.now() - t0,
        error: excerpt(redact(err.message), 240).text,
      });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      const result = { latency_ms: Date.now() - t0, exit_code: code };
      // Scrub before an adapter can truncate stderr. Keep stdout intact for protocol parsing.
      const safeStderr = redact(stderr);
      try {
        const out = adapter.parseForegroundOutput({
          stdout,
          stderr: safeStderr,
          exitCode: code ?? 1,
        });
        resolve({
          ok: true,
          ...result,
          model: resolvedCfg.model,
          reply: excerpt(redact(out.response || '').trim(), 80).text,
        });
      } catch (err) {
        // Progress events can accompany a stderr-only failure. A shortened stdout
        // diagnostic cannot be scrubbed reliably, so prefer the sanitized stderr then.
        const complete = !values.length || !stdout || stdout.includes(JSON.stringify(err.message));
        const detail = complete ? redact(err.message) : safeStderr.trim();
        const error = excerpt(detail || 'Ping failed', 240).text;
        resolve({ ok: false, ...result, error });
      }
    });
  });
}

function formatTargetStatusLabel(info) {
  if (!info.installed) return 'NOT FOUND';
  if (!info.harnessReady) return 'UNAVAILABLE';
  return info.support === 'best-effort' ? 'READY (best-effort)' : 'READY';
}

function serializePublicDiscoveredTargets(discovered) {
  return Object.fromEntries(
    Object.entries(discovered).map(([id, info]) => [
      id,
      // Keep legacy `driverReady` strictly at the public JSON boundary alongside `harnessReady`.
      { ...info, driverReady: Boolean(info?.harnessReady) },
    ])
  );
}

function formatContractLine(c) {
  if (c.ok) return `OK (${c.verified_flags} flags across ${c.probes_checked} --help probe(s))`;
  return c.error ? `FAILED (${c.error})` : `DRIFT (missing: ${c.missing_flags.join(', ')})`;
}

function printDoctorTargetBlock(id, info, contractReport, pingReport) {
  const statusLabel = formatTargetStatusLabel(info);
  const versionSuffix = info.version ? ` (${info.version})` : '';
  const selectionSuffix = info.installed && info.selection ? ` [${info.selection}]` : '';
  process.stdout.write(
    `  ${id.padEnd(8)} ${statusLabel.padEnd(20)} ` +
      `${info.binary || '-'}${versionSuffix}${selectionSuffix}\n`
  );
  if (contractReport)
    process.stdout.write(`           contract: ${formatContractLine(contractReport)}\n`);
  if (pingReport) {
    const model = pingReport.model || 'default';
    const code = pingReport.exit_code;
    const exit = code && !pingReport.error?.includes(`code ${code}`) ? `exit code ${code}: ` : '';
    const msg = pingReport.ok
      ? `OK in ${pingReport.latency_ms}ms [${model}] -> "${pingReport.reply}"`
      : `FAILED (${exit}${pingReport.error})`;
    process.stdout.write(`           ping: ${msg}\n`);
  }
}

function printStaleOverridesWarning(staleOverrides) {
  if (!staleOverrides?.length) return;
  process.stdout.write(
    '\nWarning: global/repo config pins legacy model defaults that override newer built-ins:\n'
  );
  for (const item of staleOverrides) {
    process.stdout.write(
      `  - ${item.key} = ${JSON.stringify(item.current_value)} ` +
        `(builtin: ${JSON.stringify(item.builtin_value)}; from ${item.source})\n`
    );
  }
  process.stdout.write(
    '  Reset global config to sparse `{}` with: cospan config --init --global --force\n'
  );
}

function printConfigWarnings(warnings) {
  for (const { message, source } of warnings) {
    process.stdout.write(`Warning: ${message} (${source})\n`);
  }
}

function inspectTargetProxies() {
  const reports = listActiveTargetIds().map((id) =>
    inspectProxyEnv(process.env, process.platform, loadGlobalTargetEnv(id))
  );
  const missingLoopback = LOOPBACK_NO_PROXY_HOSTS.filter((host) =>
    reports.some((report) => report.missingLoopback.includes(host))
  );
  return {
    activeProxy: reports.some((report) => report.activeProxy),
    missingLoopback,
    optedOut: reports.every((report) => report.optedOut),
    needsHint: reports.some((report) => report.needsHint),
  };
}

export async function cmdDoctor(opts) {
  const discovered = discoverAllTargets();
  const { config, overrides, warnings } = loadEffectiveConfig({
    workspaceRoot: repoRoot(),
    explicitConfigPath: opts.config,
  });
  const staleOverrides = detectStaleConfigOverrides(overrides);
  const proxyInfo = inspectTargetProxies();
  const envKeys = Object.keys(overrides).filter((key) => /^(defaultEnv|env)\./.test(key));
  const contractCheck = opts.check ? checkAllInstalledContracts(discovered) : null;
  if (contractCheck && !contractCheck.allOk) process.exitCode = 1;

  const updateInfo = await checkForUpdate({ offline: Boolean(opts.offline), config });
  const installation = {
    version: updateInfo.current_version,
    source: IS_NPM_INSTALL ? 'npm' : 'checkout/plugin',
    bin: COSPAN_BIN_PATH,
  };
  const pings = {};
  if (opts.ping) {
    const active = listActiveTargetIds().filter((id) => discovered[id]?.installed);
    await Promise.all(
      active.map(async (id) => {
        pings[id] = await pingTarget(id, discovered[id].binary, config);
      })
    );
  }
  if (opts.json) {
    const out = {
      installation,
      targets: serializePublicDiscoveredTargets(discovered),
      proxy_env: proxyInfo,
      env_keys: envKeys,
      warnings,
      update: updateInfo,
      stale_overrides: staleOverrides,
      ...(contractCheck
        ? { contracts_ok: contractCheck.allOk, contracts: contractCheck.contracts }
        : {}),
      ...(opts.ping ? { pings } : {}),
    };
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }

  process.stdout.write('cospan doctor — Target Harness Inventory\n\n');
  process.stdout.write(
    `  cospan   ${installation.version} (${installation.source}) ${installation.bin}\n`
  );
  for (const [id, info] of Object.entries(discovered)) {
    printDoctorTargetBlock(id, info, contractCheck?.contracts?.[id], pings[id]);
  }
  process.stdout.write(`\n  update   ${formatUpdateStatusLine(updateInfo)}\n`);
  if (envKeys.length) process.stdout.write(`  target env keys: ${envKeys.join(', ')}\n`);
  printConfigWarnings(warnings);
  if (proxyInfo.needsHint) {
    process.stdout.write(
      `\nProxy variables set. NO_PROXY is missing ${proxyInfo.missingLoopback.join(', ')}.\n` +
        `  cospan automatically exempts ${LOOPBACK_NO_PROXY_HOSTS.join(',')} for spawned targets ` +
        '(disable with COSPAN_LOOPBACK_NO_PROXY=0).\n'
    );
  }
  if (IS_NPM_INSTALL && updateInfo.update_available) {
    process.stdout.write('  Global CLI upgrade: npm install -g cospan@latest\n');
  }
  printStaleOverridesWarning(staleOverrides);
}

function resolveInitConfigPath(opts, root) {
  const scopes = [opts.global, opts.workspace, opts.trajectory].filter(Boolean);
  if (scopes.length > 1) {
    die('cannot combine `--global`, `--workspace`, and `--trajectory` in `cospan config --init`');
  }
  if (opts.workspace) return path.join(root, '.cospan', 'config.json');
  if (opts.trajectory) return trajectoryConfigFilePath(root);
  return globalConfigFilePath();
}

function printConfigOverridesSummary(overrides) {
  const entries = Object.entries(overrides || {});
  if (!entries.length) {
    process.stdout.write('active overrides:  none (all effective values from builtin)\n');
    return;
  }
  process.stdout.write('active overrides:\n');
  for (const [key, info] of entries) {
    process.stdout.write(
      `  - ${key} = ${JSON.stringify(info.value)} (${info.scope}: ${info.source})\n`
    );
  }
}

export function cmdConfig(opts) {
  const root = repoRoot();
  if (opts.init) {
    const targetFile = resolveInitConfigPath(opts, root);
    if (fs.existsSync(targetFile) && !opts.force) {
      die(`config file already exists at ${targetFile} (pass --force to overwrite)`);
    }
    writeConfigTemplate(targetFile);
    if (opts.json) {
      process.stdout.write(JSON.stringify({ initialized: targetFile }, null, 2) + '\n');
    } else {
      process.stdout.write(`Initialized sparse cospan config -> ${targetFile}\n`);
    }
    return;
  }

  const { config, loadedFiles, sources, overrides, warnings } = loadEffectiveConfig({
    workspaceRoot: root,
    explicitConfigPath: opts.config,
  });
  const staleOverrides = detectStaleConfigOverrides(overrides);
  const payload = {
    home_dir: cospanHomeDir(),
    trajectory_dir: workspaceTrajectoryDir(root),
    loaded_files: loadedFiles,
    sources,
    overrides,
    stale_overrides: staleOverrides,
    warnings,
    effective_config: config,
  };
  if (opts.json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return;
  }
  process.stdout.write(`cospan home:       ${payload.home_dir}\n`);
  process.stdout.write(`trajectory dir:    ${payload.trajectory_dir}\n`);
  const loadedLabel = loadedFiles.length ? loadedFiles.join(' -> ') : '(built-in defaults only)';
  process.stdout.write(`loaded configs:    ${loadedLabel}\n`);
  printConfigWarnings(warnings);
  printConfigOverridesSummary(overrides);
  printStaleOverridesWarning(staleOverrides);
  process.stdout.write(
    'init / reset:      cospan config --init [--global | --workspace | --trajectory] --force\n\n'
  );
  process.stdout.write(JSON.stringify(config, null, 2) + '\n');
}

function formatCodexRegistrationStatus(reg) {
  if (!reg.attempted) return 'skipped';
  return reg.ok ? 'OK' : 'WARN (see --json)';
}

export function cmdInstall(opts) {
  const host = (opts.host || 'all').toLowerCase();
  if (!['all', 'agy', 'codex'].includes(host)) {
    die(`invalid --host "${opts.host}" (expected all|agy|codex)`);
  }
  const outcome = runInstall({
    host,
    force: Boolean(opts.force),
    registerWithCodexCli: !opts.noCodexCli,
  });

  if (opts.json) {
    const publicOutcome = {
      ...outcome,
      discovered: serializePublicDiscoveredTargets(outcome.discovered),
    };
    process.stdout.write(JSON.stringify(publicOutcome, null, 2) + '\n');
    return;
  }

  if (outcome.configFile) {
    const verb = outcome.configFile.created ? 'Created' : 'Verified';
    process.stdout.write(`${verb} global config -> ${outcome.configFile.path}\n`);
  }
  if (outcome.targetsPath) {
    process.stdout.write(`Saved discovered target binaries -> ${outcome.targetsPath}\n`);
  } else {
    process.stdout.write('Warning: could not save discovered target binaries\n');
  }
  for (const r of outcome.results) {
    if (r.host === 'agy') {
      process.stdout.write(
        `Installed Antigravity host bundle -> ${r.pluginDir}\n` +
          `  skills: ${r.skills.join(', ')}\n`
      );
    } else if (r.host === 'codex') {
      const regStatus = formatCodexRegistrationStatus(r.registration);
      process.stdout.write(
        `Generated Codex marketplace -> ${r.marketplaceRoot}\n` +
          `  skills: ${r.skills.join(', ')}\n` +
          `  codex plugin registration: ${regStatus}\n`
      );
    }
  }
  const { overrides } = loadEffectiveConfig({ workspaceRoot: repoRoot() });
  printStaleOverridesWarning(detectStaleConfigOverrides(overrides));
}
