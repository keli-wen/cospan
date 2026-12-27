import { spawnSync } from 'node:child_process';
import { excerpt } from '../observation.mjs';
import { getTargetSpec, listActiveTargetSpecs, TARGET_CATALOG } from './catalog.mjs';
import { buildSpawnCommand } from './registry.mjs';

/**
 * Zero-token offline CLI flag contracts verified against `--help` output.
 * Derived from the authoritative target catalog in `src/runtime/targets/catalog.mjs`.
 */
export const CLI_CONTRACT_SPECS = Object.fromEntries(
  listActiveTargetSpecs().map((spec) => [spec.id, spec.contracts || []])
);

function formatProbeFailure(r) {
  const exitLabel = r.signal ? `signal ${r.signal}` : `exit ${r.status}`;
  const raw = (r.stderr || '').trim() || (r.stdout || '').trim();
  if (!raw) return exitLabel;
  return `${exitLabel}: ${excerpt(raw.replace(/\s+/g, ' '), 240).text}`;
}

function runHelpProbe(binary, probeArgs) {
  const spawnCmd = buildSpawnCommand(binary, probeArgs);
  const r = spawnSync(spawnCmd.cmd, spawnCmd.args, {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    windowsVerbatimArguments: Boolean(spawnCmd.windowsVerbatimArguments),
  });
  if (r.error) {
    return { ok: false, output: '', error: r.error.message };
  }
  if (r.status !== 0) {
    return { ok: false, output: '', error: formatProbeFailure(r) };
  }
  const output = `${r.stdout || ''}\n${r.stderr || ''}`;
  return { ok: true, output, error: null };
}

export function checkTargetCliContract(targetId, binary, { catalog = TARGET_CATALOG } = {}) {
  const spec = getTargetSpec(targetId, catalog);
  if (!spec) {
    return {
      ok: false,
      probes_checked: 0,
      verified_flags: 0,
      missing_flags: [],
      error: `unknown target ${targetId}`,
    };
  }
  if (!binary) {
    return {
      ok: false,
      probes_checked: 0,
      verified_flags: 0,
      missing_flags: [],
      error: 'binary not installed',
    };
  }

  const probes = spec.contracts || [];
  const missingFlags = [];
  let verifiedFlags = 0;

  for (const probe of probes) {
    const res = runHelpProbe(binary, probe.args);
    if (!res.ok) {
      return {
        ok: false,
        probes_checked: probes.length,
        verified_flags: verifiedFlags,
        missing_flags: missingFlags,
        error: `probe \`${spec.id} ${probe.args.join(' ')}\` failed: ${res.error}`,
      };
    }
    for (const flag of probe.requiredFlags) {
      if (res.output.includes(flag)) {
        verifiedFlags += 1;
      } else {
        missingFlags.push(`${probe.args.join(' ')}: ${flag}`);
      }
    }
  }

  return {
    ok: missingFlags.length === 0,
    probes_checked: probes.length,
    verified_flags: verifiedFlags,
    missing_flags: missingFlags,
    error: null,
  };
}

export function checkAllInstalledContracts(discovered, { catalog = TARGET_CATALOG } = {}) {
  const contracts = {};
  let allOk = true;
  for (const [id, info] of Object.entries(discovered)) {
    if (!info?.installed || !info.harnessReady) continue;
    const report = checkTargetCliContract(id, info.binary, { catalog });
    contracts[id] = report;
    if (!report.ok) allOk = false;
  }
  return { allOk, contracts };
}
