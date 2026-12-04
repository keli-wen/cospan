import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MODELS_CACHE_VERSION,
  discoverAllModels,
  discoverTargetModels,
  effortsForTarget,
  parseAgyModels,
  parseCodexModelsCache,
  parseDshProfileModels,
} from '../../src/model-catalog.mjs';
import { setGlobalConfigValue } from '../../src/config.mjs';

const AGY_OUTPUT = [
  'Fetching available models...',
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
  'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
  'gemini-4-carbon-high\tGemini 4 Carbon (High)',
  'gemini-pro-orchestrator\tGemini Pro Orchestrator',
  'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
  '',
].join('\n');

const DSH_YAML = [
  '- id: llm-pi-ai',
  '  name: magpie',
  '  config:',
  '    providers:',
  '      magpie:',
  '        displayName: magpie',
  '        models:',
  '          - id: group/deepseek-v4.1-flash',
  '            name: DeepSeek-V4.1-Flash · routing group',
  '            reasoningEfforts:',
  '              low: low',
  '              high: high',
  '              max: max',
  '          - id: group/hy4',
  '            name: Hy4 · routing group',
  '            reasoningEfforts:',
  '              high: high',
  '      other:',
  '        models:',
  '          - id: plain-model',
  '            name: Plain',
  '- id: agent-default-model',
  '  config:',
  '    provider: magpie',
  '',
].join('\n');

const DSH_SECOND_PROFILE_YAML = [
  '- id: llm-pi-ai',
  '  name: magpie',
  '  config:',
  '    providers:',
  '      aidock:',
  '        models:',
  '          - id: deepseek-v4-1-flash-261017',
  '            name: DeepSeek V4.1 Flash (Aidock)',
  '            reasoningEfforts:',
  '              low: low',
  '              high: high',
  '- id: agent-default-model',
  '  config:',
  '    provider: magpie',
  '',
].join('\n');

// The dsh target honours DSH_HOME, so isolate it the same way.
function withDshHome(root, fn) {
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
  }
}

function withTempHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-test-'));
  const prevHome = process.env.COSPAN_HOME;
  process.env.COSPAN_HOME = home;
  try {
    return fn(home);
  } finally {
    if (prevHome === undefined) delete process.env.COSPAN_HOME;
    else process.env.COSPAN_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('parseAgyModels collapses per-effort variants into families', () => {
  const models = parseAgyModels(AGY_OUTPUT);
  const neon = models.find((m) => m.id === 'gemini-4-neon');
  assert.ok(neon);
  assert.deepEqual(neon.efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(neon.label, 'Gemini 4 Neon');
  const carbon = models.find((m) => m.id === 'gemini-4-carbon');
  assert.deepEqual(carbon.efforts, ['medium', 'high']);
  const orchestrator = models.find((m) => m.id === 'gemini-pro-orchestrator');
  assert.deepEqual(orchestrator.efforts, []);
  assert.ok(models.some((m) => m.id === 'claude-opus-5-5'));
});

test('parseCodexModelsCache reads slug and display name', () => {
  const models = parseCodexModelsCache(
    JSON.stringify({ models: [{ slug: 'group/gpt-6.2-sol', display_name: 'GPT-6.2 Sol' }] })
  );
  assert.deepEqual(models, [
    { id: 'group/gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: effortsForTarget('codex') },
  ]);
});

test('parseCodexModelsCache skips entries codex hides from its picker', () => {
  const models = parseCodexModelsCache(
    JSON.stringify({
      models: [
        { slug: 'group/gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' },
        { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
      ],
    })
  );
  assert.deepEqual(
    models.map((model) => model.id),
    ['group/gpt-6.2-sol']
  );
});

test('discoverTargetModels re-reads codex catalogs instead of caching them', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-codex-live-'));
  try {
    const codexHome = path.join(home, '.codex');
    fs.mkdirSync(codexHome, { recursive: true });
    const file = path.join(codexHome, 'models_cache.json');
    const write = (slugs) =>
      fs.writeFileSync(file, JSON.stringify({ models: slugs.map((slug) => ({ slug })) }));
    const cachePath = path.join(home, 'models-cache.json');
    write(['group/first']);
    const first = discoverTargetModels('codex', { cachePath, deps: { home } });
    assert.deepEqual(
      first.models.map((model) => model.id),
      ['group/first']
    );
    write(['group/second']);
    const second = discoverTargetModels('codex', { cachePath, deps: { home } });
    assert.equal(second.cached, false);
    assert.deepEqual(
      second.models.map((model) => model.id),
      ['group/second']
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('parseDshProfileModels prefixes the provider and keeps declared efforts', () => {
  const { models } = parseDshProfileModels(DSH_YAML);
  const flash = models.find((m) => m.id === 'magpie/group/deepseek-v4.1-flash');
  assert.ok(flash, JSON.stringify(models));
  assert.deepEqual(flash.efforts, ['low', 'high', 'max']);
  assert.equal(flash.label, 'DeepSeek-V4.1-Flash · routing group');
  const hy4 = models.find((m) => m.id === 'magpie/group/hy4');
  assert.deepEqual(hy4.efforts, ['high']);
  // A provider without reasoningEfforts falls back to the native dsh set.
  const plain = models.find((m) => m.id === 'other/plain-model');
  assert.deepEqual(plain.efforts, ['off', 'low', 'high', 'max']);
});

test('discoverTargetModels merges every dsh profile and provider', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-dsh-'));
  try {
    const root = path.join(home, '.dsh');
    const files = new Map([
      [path.join(root, 'profiles', 'desktop', 'cordis.patch.yml'), DSH_YAML],
      [path.join(root, 'profiles', 'headless', 'cordis.patch.yml'), DSH_SECOND_PROFILE_YAML],
    ]);
    const result = withDshHome(root, () =>
      discoverTargetModels('dsh', {
        cachePath: path.join(home, 'models-cache.json'),
        deps: {
          home,
          resolveBinary: () => null,
          run: () => ({ status: 0, stdout: '' }),
          readFile: (file) => {
            if (!files.has(file)) throw new Error(`missing ${file}`);
            return files.get(file);
          },
          readdir: () => [
            { name: 'desktop', isDirectory: () => true },
            { name: 'headless', isDirectory: () => true },
            { name: 'node_modules', isDirectory: () => true },
          ],
        },
      })
    );
    const ids = result.models.map((model) => model.id);
    assert.ok(ids.includes('magpie/group/hy4'), ids.join(','));
    assert.ok(ids.includes('aidock/deepseek-v4-1-flash-261017'), ids.join(','));
    assert.ok(ids.includes('deepseek-official/deepseek-flash'), ids.join(','));
    assert.match(result.source, /2 files/u);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels falls back to builtin dsh providers', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-dsh-builtin-'));
  try {
    const result = withDshHome(path.join(home, '.dsh'), () =>
      discoverTargetModels('dsh', {
        cachePath: path.join(home, 'models-cache.json'),
        deps: {
          home,
          resolveBinary: () => null,
          run: () => ({ status: 0, stdout: '' }),
          readFile: () => {
            throw new Error('missing');
          },
          readdir: () => {
            throw new Error('missing');
          },
        },
      })
    );
    const ids = result.models.map((model) => model.id);
    assert.ok(ids.includes('deepseek-official/deepseek-flash'), ids.join(','));
    assert.ok(ids.includes('deepseek-official/deepseek-v4-pro'), ids.join(','));
    assert.match(result.warning, /builtin/u);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels reads claude settings and keeps the aliases', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-claude-'));
  try {
    const result = discoverTargetModels('claude', {
      cachePath: path.join(home, 'models-cache.json'),
      deps: {
        home,
        resolveBinary: () => null,
        run: () => ({ status: 0, stdout: '' }),
        readFile: (file) => {
          if (file.includes('.claude') && file.endsWith('settings.json')) {
            return JSON.stringify({
              model: 'claude-sonnet-5-5',
              availableModels: ['opus', 'haiku'],
            });
          }
          throw new Error(`missing ${file}`);
        },
      },
    });
    const ids = result.models.map((model) => model.id);
    assert.ok(ids.includes('opus'), ids.join(','));
    assert.ok(ids.includes('haiku'), ids.join(','));
    assert.ok(ids.includes('claude-sonnet-5-5'), ids.join(','));
    assert.ok(ids.includes('fable'), ids.join(','));
    assert.equal(result.source, 'claude settings');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels caches and honours refresh', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-cache-'));
  try {
    const cachePath = path.join(home, 'models-cache.json');
    let calls = 0;
    const deps = {
      home,
      resolveBinary: () => '/fake/agy',
      run: () => {
        calls += 1;
        return { status: 0, stdout: AGY_OUTPUT };
      },
      readFile: (p) => fs.readFileSync(p, 'utf8'),
    };
    const first = discoverTargetModels('agy', { cachePath, deps, now: 1000 });
    assert.equal(first.cached, false);
    assert.equal(calls, 1);
    const second = discoverTargetModels('agy', { cachePath, deps, now: 2000 });
    assert.equal(second.cached, true);
    assert.equal(calls, 1);
    const refreshed = discoverTargetModels('agy', { cachePath, deps, now: 3000, refresh: true });
    assert.equal(refreshed.cached, false);
    assert.equal(calls, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels treats the agy probe as authoritative over aliases', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-agy-live-'));
  try {
    const result = discoverTargetModels('agy', {
      cachePath: path.join(home, 'models-cache.json'),
      deps: {
        home,
        resolveBinary: () => '/fake/agy',
        run: () => ({ status: 0, stdout: 'gemini-4-carbon-high\tGemini 4 Carbon (High)\n' }),
        readFile: () => {
          throw new Error('missing');
        },
      },
    });
    // agy no longer offers the families cospan still aliases; the picker must not show them.
    assert.deepEqual(
      result.models.map((model) => model.id),
      ['gemini-4-carbon']
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels ignores a cache written by an older cospan', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-cache-version-'));
  try {
    const cachePath = path.join(home, 'models-cache.json');
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        targets: {
          agy: {
            source: 'agy models',
            fetched_at: 5000,
            models: [{ id: 'gemini-3.8-flash', label: 'gemini-3.8-flash', efforts: [] }],
          },
        },
      })
    );
    let calls = 0;
    const result = discoverTargetModels('agy', {
      cachePath,
      now: 6000,
      deps: {
        home,
        resolveBinary: () => '/fake/agy',
        run: () => {
          calls += 1;
          return { status: 0, stdout: AGY_OUTPUT };
        },
        readFile: (p) => fs.readFileSync(p, 'utf8'),
      },
    });
    assert.equal(result.cached, false);
    assert.equal(calls, 1);
    assert.ok(!result.models.some((model) => model.id === 'gemini-3.8-flash'));
    assert.equal(JSON.parse(fs.readFileSync(cachePath, 'utf8')).version, MODELS_CACHE_VERSION);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels degrades to a warning instead of throwing', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-degrade-'));
  try {
    const cachePath = path.join(home, 'models-cache.json');
    const result = discoverTargetModels('agy', {
      cachePath,
      deps: {
        home,
        resolveBinary: () => '/fake/agy',
        run: () => ({ status: 1, stdout: '' }),
        readFile: () => {
          throw new Error('missing');
        },
      },
    });
    const ids = result.models.map((model) => model.id);
    assert.ok(ids.includes('gemini-4-neon'));
    assert.match(result.warning, /agy models failed/u);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels reads the codex catalog plus the configured model', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-codex-'));
  try {
    const codexHome = path.join(home, '.codex');
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(
      path.join(codexHome, 'config.toml'),
      'model = "group/only-in-config"\n\n[model_providers.custom]\nname = "magpie"\n'
    );
    fs.writeFileSync(
      path.join(codexHome, 'models_cache.json'),
      JSON.stringify({ models: [{ slug: 'group/gpt-6.2-sol', display_name: 'GPT 6.2 Sol' }] })
    );
    const result = discoverTargetModels('codex', {
      cachePath: path.join(home, 'models-cache.json'),
      deps: { home },
    });
    const ids = result.models.map((model) => model.id);
    assert.ok(ids.includes('group/gpt-6.2-sol'));
    assert.ok(ids.includes('group/only-in-config'));
    assert.ok(result.source.endsWith('models_cache.json'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels keeps builtin codex ids when no catalog exists', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-codex-none-'));
  try {
    const result = discoverTargetModels('codex', {
      cachePath: path.join(home, 'models-cache.json'),
      deps: { home, resolveBinary: () => null },
    });
    const ids = result.models.map((model) => model.id);
    assert.ok(ids.includes('gpt-6.2-sol'));
    assert.match(result.warning, /no codex model catalog/u);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverTargetModels only caches probe-based targets', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-policy-'));
  try {
    const cachePath = path.join(home, 'models-cache.json');
    const deps = { home, resolveBinary: () => null, run: () => ({ status: 1, stdout: '' }) };
    for (const target of ['codex', 'dsh', 'claude']) {
      discoverTargetModels(target, { cachePath, deps });
      const again = discoverTargetModels(target, { cachePath, deps });
      assert.equal(again.cached, false, `${target} must be read live`);
    }
    discoverTargetModels('agy', { cachePath, deps });
    assert.equal(discoverTargetModels('agy', { cachePath, deps }).cached, true);
    const stored = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    assert.deepEqual(Object.keys(stored.targets), ['agy']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('discoverAllModels returns an envelope with every requested target', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-models-all-'));
  try {
    const result = discoverAllModels({
      targets: ['claude'],
      cachePath: path.join(home, 'models-cache.json'),
      deps: { home, resolveBinary: () => null, run: () => ({ status: 0, stdout: '' }) },
    });
    assert.equal(result.ok, true);
    assert.ok(result.targets.claude);
    assert.ok(result.targets.claude.models.some((model) => model.id === 'sonnet'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('setGlobalConfigValue merges sparsely, deletes on null, and keeps a backup', () => {
  withTempHome((home) => {
    const file = path.join(home, 'config.json');
    fs.writeFileSync(
      file,
      JSON.stringify({ defaults: { codex: { model: 'sol' } }, custom: { keep: true } }) + '\n'
    );

    setGlobalConfigValue('defaults.dsh.model=wb');
    let parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.defaults.dsh.model, 'wb');
    assert.equal(parsed.defaults.codex.model, 'sol');
    assert.deepEqual(parsed.custom, { keep: true });
    assert.ok(fs.existsSync(`${file}.bak`));

    setGlobalConfigValue('mappings.dsh.zflash=magpie/group/zglm-5.3-flash');
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.mappings.dsh.zflash, 'magpie/group/zglm-5.3-flash');

    setGlobalConfigValue('defaults.dsh.model=null');
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.defaults.dsh, undefined);

    assert.throws(() => setGlobalConfigValue('bogus.dsh.model=x'), /invalid config group/u);
    assert.throws(() => setGlobalConfigValue('defaults.nope.model=x'), /unknown target/u);
    assert.throws(() => setGlobalConfigValue('defaults.dsh.unknown=x'), /invalid defaults key/u);
    assert.throws(() => setGlobalConfigValue('defaults.dsh.model'), /invalid assignment/u);
  });
});
