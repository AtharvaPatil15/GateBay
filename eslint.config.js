import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '.github/modernize/**',
      '.local/**',
      '**/dist/**',
      '**/coverage/**',
      'db/generated/**',
      'docs/**',
      '.remember/**',
      '*.html',
      'apps/web/next-env.d.ts',
    ],
  },
  { languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  // A hook with a missing dependency keeps using old values (a language change once left sync messages in English).
  {
    files: ['**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  // Rule 3 of HANDOFF: never use the bare database client. Only packages/db may touch it.
  {
    files: ['**/*.{ts,tsx,js,mjs}'],
    ignores: ['packages/db/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@prisma/client', '@prisma/client/*', '**/db/generated/**', 'pg'],
              message:
                'Use the tenant-scoped client from @gatebay/db. The bare database client is banned (doc 03 section 3.4).',
            },
          ],
        },
      ],
    },
  },
  // Tests and end-to-end specs build fixtures with a superuser connection; they never ship, so the pg import is allowed there.
  {
    files: ['**/test/**/*.ts', '**/*.test.ts', 'e2e/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@prisma/client', '@prisma/client/*', '**/db/generated/**'],
              message: 'Use the tenant-scoped client from @gatebay/db.',
            },
          ],
        },
      ],
    },
  },
);
