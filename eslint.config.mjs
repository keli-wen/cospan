import js from '@eslint/js';
import prettierConfig from 'eslint-config-prettier';
import importX from 'eslint-plugin-import-x';
import nodePlugin from 'eslint-plugin-n';
import globals from 'globals';

const ENTRY_LAYERS = ['./src/cli', './src/cli.mjs', './src/mcp', './src/sidecar'];
const RUNTIME_FORBIDDEN = [...ENTRY_LAYERS, './src/hosts'];

export default [
  {
    ignores: ['node_modules/**', '.cospan/**', 'dsh/client.js'],
  },
  js.configs.recommended,
  {
    files: ['**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    plugins: {
      'import-x': importX,
      n: nodePlugin,
    },
    rules: {
      'import-x/no-cycle': ['error', { ignoreExternal: true }],
      'import-x/no-restricted-paths': [
        'error',
        {
          zones: [
            {
              target: './src',
              from: './web',
              message: 'src/**/*.mjs must load web/ assets as files.',
            },
            {
              target: ['./src/runtime/observation.mjs', './src/runtime/targets'],
              from: [
                './src/runtime/harnesses',
                './src/runtime/jobs',
                './src/runtime/flow',
                ...RUNTIME_FORBIDDEN,
              ],
              message:
                'runtime/observation.mjs and runtime/targets/* are leaf layers; ' +
                'move shared constants/helpers into runtime/observation.mjs or runtime/targets/.',
            },
            {
              target: './src/runtime/harnesses',
              from: ['./src/runtime/jobs', './src/runtime/flow', ...RUNTIME_FORBIDDEN],
              message:
                'runtime/harnesses/* may use runtime/observation.mjs and runtime/targets/*; ' +
                'move shared primitives there instead of importing jobs, flow, cli, mcp, or hosts.',
            },
            {
              target: './src/runtime/jobs',
              from: ['./src/runtime/flow', ...RUNTIME_FORBIDDEN],
              message:
                'runtime/jobs/* must not import runtime/flow, cli, mcp, or hosts; ' +
                'place shared job contracts in runtime/jobs/contract.mjs or runtime/targets/.',
            },
            {
              target: './src/runtime/flow',
              from: RUNTIME_FORBIDDEN,
              message:
                'runtime/flow/* must not import cli, mcp, or hosts; ' +
                'use runtime/jobs/*, runtime/harnesses/*, or runtime/targets/* instead.',
            },
            {
              target: './src/runtime',
              from: ['./dsh', './bin'],
              message: 'src/runtime/* must never import host adapters (dsh/) or bin/ entrypoints.',
            },
            {
              target: './src/mcp',
              from: './',
              except: ['./src/mcp'],
              message:
                'src/mcp/* is copied verbatim into Codex plugin bundles; ' +
                'keep all imports inside src/mcp/ or node: built-ins.',
            },
            {
              target: './src/hosts/adapters',
              from: ['./src/runtime', ...ENTRY_LAYERS],
              message: 'Host adapters must use hosts/job-stream.mjs or hosts/sidebar/*.',
            },
            {
              target: './src/hosts',
              from: ENTRY_LAYERS,
              message:
                'src/hosts/* must not import cli or mcp; ' +
                'use runtime/targets/package-bin.mjs or runtime/jobs/tree.mjs for shared helpers.',
            },
          ],
        },
      ],
      'import-x/extensions': [
        'error',
        'ignorePackages',
        { mjs: 'always', js: 'never', cjs: 'never' },
      ],
      'n/file-extension-in-import': ['error', 'always'],
      'n/prefer-node-protocol': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['web/**/*.js', 'dsh/client-bridge.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser },
  },
  prettierConfig,
  {
    files: ['**/*.mjs', 'web/**/*.js', 'dsh/client-bridge.js'],
    rules: {
      'max-lines': ['error', { max: 600, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['error', { max: 120, skipBlankLines: true, skipComments: true }],
      'max-depth': ['error', 4],
      complexity: ['error', 20],
      'max-len': [
        'error',
        {
          code: 100,
          tabWidth: 2,
          ignoreUrls: true,
          ignoreRegExpLiterals: true,
        },
      ],
    },
  },
];
