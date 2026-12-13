// @ts-check
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/.next/**',
      '**/test-results/**',
      '**/playwright-report/**',
      'examples/nextjs/next-env.d.ts',
      'dashboard/next-env.d.ts',
      'website/next-env.d.ts',
      'website/out/**',
      // Standalone Expo app with its own dependencies; type-checked and bundled in its own CI job.
      'examples/react-native/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['eslint.config.js', 'scripts/*.mjs'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
    },
  },
  {
    // The sync core must stay platform-neutral: browser and React Native APIs are injected via Platform.
    files: ['packages/core/src/**/*.ts', 'packages/protocol/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'core must not use browser globals; inject via Platform.' },
        { name: 'document', message: 'core must not use browser globals; inject via Platform.' },
        { name: 'navigator', message: 'core must not use browser globals; inject via Platform.' },
        { name: 'indexedDB', message: 'core must not use IndexedDB directly; use a StorageAdapter.' },
        { name: 'localStorage', message: 'core must not use localStorage.' },
      ],
    },
  },
  {
    // Benchmarks report their measurements on the console.
    files: ['packages/*/bench/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // Example apps report unexpected failures to the browser console.
    files: ['examples/**/*.ts', 'examples/**/*.tsx'],
    rules: { 'no-console': ['error', { allow: ['warn', 'error'] }] },
  },
  {
    files: ['packages/react/**/*.tsx', 'examples/**/*.tsx', 'dashboard/**/*.tsx', 'website/**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    // Dev scripts and test child processes run in Node and report to the terminal.
    files: ['scripts/**/*.mjs', 'packages/*/test/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: { 'no-console': 'off' },
  },
);
