import { getTargetSpec, listActiveTargetIds } from '../targets/catalog.mjs';
import { agyAdapter } from './agy.mjs';
import { claudeAdapter } from './claude.mjs';
import { codexAdapter } from './codex.mjs';
import { dshAdapter } from './dsh.mjs';
import { grokAdapter } from './grok.mjs';
import { kiroAdapter } from './kiro.mjs';
import { piAdapter } from './pi.mjs';

const ADAPTERS = [
  agyAdapter,
  codexAdapter,
  claudeAdapter,
  dshAdapter,
  grokAdapter,
  kiroAdapter,
  piAdapter,
];

function buildHarnessRegistry(adapters) {
  const byId = new Map();
  for (const adapter of adapters) {
    const id = typeof adapter?.id === 'string' ? adapter.id.trim().toLowerCase() : '';
    if (!id) throw new Error('Harness adapter is missing a valid string `id`.');
    if (byId.has(id)) throw new Error(`Duplicate harness adapter registration for "${id}".`);
    const spec = getTargetSpec(id);
    if (!spec) {
      throw new Error(`Harness adapter "${id}" is not registered as an implemented target.`);
    }
    byId.set(id, {
      ...adapter,
      id: spec.id,
      displayName: adapter.displayName || spec.displayName,
      installHint: adapter.installHint || spec.discovery?.installHint || '',
      support: spec.support,
      skill: spec.skill,
      supportsResume: spec.resume?.supported === true,
    });
  }

  const ordered = {};
  for (const id of listActiveTargetIds()) {
    const bound = byId.get(id);
    if (!bound) throw new Error(`Implemented target "${id}" is missing a harness adapter.`);
    ordered[id] = bound;
  }
  return Object.freeze(ordered);
}

export const HARNESSES = buildHarnessRegistry(ADAPTERS);

export { listActiveTargetIds };

export function getHarness(targetId) {
  const activeIds = listActiveTargetIds();
  if (!targetId) {
    throw new Error(`missing target harness: pass \`--to <${activeIds.join('|')}>\``);
  }
  const id = String(targetId).toLowerCase();
  if (Object.hasOwn(HARNESSES, id)) return HARNESSES[id];
  throw new Error(`unknown target "${targetId}" (active targets: ${activeIds.join(', ')})`);
}
