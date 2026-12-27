import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inheritedDshPatch,
  readDshProfilePatch,
} from '../../src/runtime/harnesses/dsh-profile.mjs';

test('dsh filters unsafe metadata recursively and requires valid model ids', () => {
  const credentialKeys = [
    'headers',
    'defaultHeaders',
    'customHeaders',
    'apiKey',
    'xApiKey',
    'accessKey',
    'secretKey',
    'privateKey',
    'refreshToken',
    'authToken',
    'bearerToken',
    'token',
    'secret',
    'apiSecret',
    'password',
    'passphrase',
    'authorization',
    'bearer',
    'baseURL',
    'apiKeyEnv',
    '__proto__',
    'constructor',
    'prototype',
    '!!js key',
  ];
  const blocked = Object.fromEntries(credentialKeys.map((key) => [key, 'fixture-secret']));
  const id = 'llm-pi-ai';
  const model = {
    id: 'custom-model',
    name: 'Basic Reasoning Model',
    maxTokens: 4096,
    reasoningEfforts: { 'future-level': 'future-wire' },
  };
  const route = {
    baseURL: 'https://gateway.example.invalid/v1',
    apiKeyEnv: 'CUSTOM_PROVIDER_API_KEY',
    api: 'openai-completions',
    authHeader: true,
  };
  const entry = {
    id,
    config: {
      providers: {
        ['__proto__']: route,
        constructor: route,
        prototype: route,
        headers: route,
        'custom-provider': {
          ...route,
          unsafeOnly: blocked,
          future: [
            '!!js fixture',
            'https://user:fixture@gateway.example.invalid/v1',
            'https://gateway.example.invalid/v1?signed=fixture',
            '//gateway.example.invalid/v1#fixture',
            'file:/fixture',
            'Bearer fixture',
            { __jsExpr: 'fixture', displayName: 'discard the expression wrapper' },
            Object.create({ inherited: 'fixture' }),
            Infinity,
            { ...blocked, safe: [true, 0, null, []] },
          ],
          models: [
            { ...model, ...blocked, future: { count: 2 } },
            { id: '!!js fixture' },
            { id: '//gateway.example.invalid/v1' },
            { id: ' ' },
            { name: 'missing id' },
            null,
          ],
        },
      },
    },
  };
  assert.deepEqual(inheritedDshPatch(entry, 'custom-provider'), {
    id,
    config: {
      providers: {
        headers: route,
        'custom-provider': {
          ...route,
          future: [{ safe: [true, 0, null, []] }],
          models: [{ ...model, future: { count: 2 } }],
        },
      },
    },
  });
  assert.throws(
    () =>
      inheritedDshPatch(
        {
          id,
          config: {
            providers: {
              'custom-provider': {
                ...route,
                defaultHeaders: { 'X-Custom-Auth': 'fixture-secret' },
              },
            },
          },
        },
        'custom-provider'
      ),
    /inline credentials or custom headers/
  );
});

test('dsh block-YAML profile preserves nested reasoningEfforts and model metadata', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cospan-dsh-yaml-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const desktopDir = path.join(home, 'profiles', 'desktop');
  fs.mkdirSync(desktopDir, { recursive: true });
  fs.writeFileSync(
    path.join(desktopDir, 'cordis.patch.yml'),
    [
      '- id: agent-default-model',
      '  config:',
      '    provider: custom-provider',
      '    model: custom-model',
      '    reasoningEffort: high',
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      custom-provider:',
      '        baseURL: https://gateway.example.invalid/v1',
      '        apiKeyEnv: CUSTOM_PROVIDER_API_KEY',
      '        api: openai-completions',
      '        authHeader: true',
      '        models:',
      '          - id: custom-model',
      '            name: Basic Reasoning Model',
      '            input:',
      '              - text',
      '              - image',
      '            reasoningEfforts:',
      '              off: null',
      '              high: high',
      '            customHeaders:',
      '              X-Secret: fixture-secret',
    ].join('\n'),
    'utf8'
  );
  const indexed = readDshProfilePatch(home, 'desktop');
  const overlay = [...indexed.values()]
    .map((entry) => inheritedDshPatch(entry, 'custom-provider'))
    .filter(Boolean);
  assert.deepEqual(overlay, [
    {
      id: 'agent-default-model',
      config: {
        provider: 'custom-provider',
        model: 'custom-model',
        reasoningEffort: 'high',
      },
    },
    {
      id: 'llm-pi-ai',
      config: {
        providers: {
          'custom-provider': {
            baseURL: 'https://gateway.example.invalid/v1',
            apiKeyEnv: 'CUSTOM_PROVIDER_API_KEY',
            api: 'openai-completions',
            authHeader: true,
            models: [
              {
                id: 'custom-model',
                name: 'Basic Reasoning Model',
                input: ['text', 'image'],
                reasoningEfforts: { off: null, high: 'high' },
              },
            ],
          },
        },
      },
    },
  ]);
});
