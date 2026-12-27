import fs from 'node:fs';
import path from 'node:path';
import {
  formatTargetList,
  listActiveTargetSpecs,
  TARGET_CATALOG,
} from '../../runtime/targets/catalog.mjs';
import { PACKAGE_ROOT } from '../../runtime/targets/package-bin.mjs';

const CANONICAL_EFFORT_ORDER = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
];

function buildEffortEnum(specs) {
  const seen = new Set();
  for (const spec of specs) {
    for (const val of spec.config?.efforts?.values || []) seen.add(val);
  }
  const ordered = CANONICAL_EFFORT_ORDER.filter((v) => seen.has(v));
  for (const v of seen) {
    if (!ordered.includes(v)) ordered.push(v);
  }
  return ordered;
}

function buildModelParamDesc(specs) {
  const seen = new Set();
  const groups = [];
  for (const spec of specs) {
    const fresh = (spec.config?.modelShortcuts || []).filter((s) => !seen.has(s));
    if (!fresh.length) continue;
    for (const s of fresh) seen.add(s);
    groups.push(fresh.join('/'));
  }
  const examples = groups.length ? ` (pass verbatim, e.g. ${groups.join(', ')})` : '';
  return (
    `Optional model shortcut${examples}, explicit full model ID, or <provider>/<model>. ` +
    'Omit when unspecified to use cospan effective defaults; never guess version numbers ' +
    'or append effort suffixes.'
  );
}

function buildEffortParamDesc(specs) {
  const perTarget = [];
  for (const spec of specs) {
    const efforts = spec.config?.efforts;
    if (!efforts?.values?.length) continue;
    const note = efforts.qualifier ? ` (${efforts.qualifier.replaceAll('`', '')})` : '';
    perTarget.push(`${spec.id}: ${efforts.values.join('|')}${note}`);
  }
  const suffix = perTarget.length
    ? ` Supported values per target: ${perTarget.join('; ')}. ` +
      'Pass only values supported by the chosen target.'
    : '';
  return (
    'Optional reasoning effort override. Pass separately instead of appending ' +
    `effort suffixes (such as -medium) to model.${suffix}`
  );
}

function buildContinueToolDesc(specs) {
  const flagGroups = new Map();
  for (const spec of specs) {
    if (!spec.resume?.supported || !spec.resume.flag) continue;
    const ids = flagGroups.get(spec.resume.flag) || [];
    ids.push(spec.id);
    flagGroups.set(spec.resume.flag, ids);
  }
  const hintList = [...flagGroups.entries()]
    .map(([flag, ids]) => `\`${flag}\` in ${ids.join('/')}`)
    .join(', ');
  const parenthetical = hintList ? ` (${hintList})` : '';
  return (
    `Continue a previous job in its native target conversation/thread${parenthetical}. ` +
    'Pass either `id` or `last: true`. Returns a new linked `job_id`; ' +
    'collect it with `cospan_wait`.'
  );
}

function buildMcpTargetsMetadata(catalog = TARGET_CATALOG) {
  const specs = listActiveTargetSpecs(catalog);
  const targetEnum = specs.map((spec) => spec.id);
  const effortEnum = buildEffortEnum(specs);
  const backtickComma = formatTargetList(targetEnum, { quote: '`' });
  const backtickOr = formatTargetList(targetEnum, { quote: '`', conjunction: 'or' });

  return {
    TARGET_ENUM: targetEnum,
    EFFORT_ENUM: effortEnum,
    MODEL_PARAM_DESC: buildModelParamDesc(specs),
    EFFORT_PARAM_DESC: buildEffortParamDesc(specs),
    MCP_INSTRUCTIONS:
      'Use cospan_send + cospan_wait (always passing your workspace `cwd`) to delegate tasks ' +
      `to external headless harnesses (${backtickComma}), or cospan_flow + cospan_wait to run ` +
      'programmable cross-harness workflows, and collect results cleanly without polling.',
    SEND_TOOL_DESC:
      'Launch an asynchronous background delegation job to an external headless harness ' +
      `(${backtickOr}). Returns immediately with \`job_id\`; call \`cospan_wait\` next to ` +
      'collect its output.',
    ASK_TOOL_DESC: `Run a fast, synchronous, read-only foreground Q&A check against ${backtickOr}.`,
    CONTINUE_TOOL_DESC: buildContinueToolDesc(specs),
  };
}

function splitJsonStringChunks(value, maxChunkJsonLen = 94) {
  const chunks = [];
  let rest = value;
  while (rest.length > 0) {
    let end = rest.length;
    while (end > 1 && JSON.stringify(rest.slice(0, end)).length > maxChunkJsonLen) {
      const space = rest.lastIndexOf(' ', end - 2);
      end = space > 0 && space + 1 < end ? space + 1 : Math.floor(end / 2);
    }
    chunks.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return chunks;
}

function formatMetadataExport(key, value) {
  if (Array.isArray(value)) {
    const items = value.map((item) => `  ${JSON.stringify(item)},`);
    return ['// prettier-ignore', `export const ${key} = [`, ...items, '];'];
  }
  const single = `export const ${key} = ${JSON.stringify(value)};`;
  if (single.length <= 100) return ['// prettier-ignore', single];
  const chunks = splitJsonStringChunks(value);
  const body = chunks.map((chunk, idx) => {
    const suffix = idx + 1 < chunks.length ? ' +' : ';';
    return `  ${JSON.stringify(chunk)}${suffix}`;
  });
  return ['// prettier-ignore', `export const ${key} =`, ...body];
}

export function renderMcpTargetsMetadataModule(catalog = TARGET_CATALOG) {
  const meta = buildMcpTargetsMetadata(catalog);
  const lines = [
    '// Generated by `npm run sync:bundles` from src/runtime/targets/catalog.mjs. Do not edit.',
    '',
    ...Object.entries(meta).flatMap(([key, value]) => formatMetadataExport(key, value)),
  ];
  return `${lines.join('\n')}\n`;
}

export function syncMcpTargetsMetadata({
  packageRoot = PACKAGE_ROOT,
  catalog = TARGET_CATALOG,
} = {}) {
  const outPath = path.join(packageRoot, 'src', 'mcp', 'targets-metadata.mjs');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, renderMcpTargetsMetadataModule(catalog));
  return outPath;
}
