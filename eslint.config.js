import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'spike/**', '.wrangler/**'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['**/*.test.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    // Runtime-agnostic packages must also run on Cloudflare Workers: Web APIs only (DESIGN §14.2).
    files: ['packages/{shared,mcp-server,cd-api}/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: '^node:', message: 'Use Web APIs: this package also runs on Workers.' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'process', message: 'Pass config in instead: this package also runs on Workers.' },
        {
          name: 'Buffer',
          message: 'Use Uint8Array/TextEncoder: this package also runs on Workers.',
        },
      ],
    },
  },
  {
    // The in-chat panel: a browser bundle. Session data lives in memory only (DESIGN §20).
    files: ['packages/ui/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'localStorage', message: 'Keep session data in memory only (DESIGN §20).' },
        { name: 'sessionStorage', message: 'Keep session data in memory only (DESIGN §20).' },
        { name: 'indexedDB', message: 'Keep session data in memory only (DESIGN §20).' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'document', property: 'cookie', message: 'No cookies (DESIGN §20).' },
        { object: 'window', property: 'localStorage', message: 'Memory only (DESIGN §20).' },
        { object: 'window', property: 'sessionStorage', message: 'Memory only (DESIGN §20).' },
      ],
      'no-restricted-imports': [
        'error',
        { patterns: [{ regex: '^node:', message: 'Browser code: no Node APIs.' }] },
      ],
    },
  },
  prettier,
);
