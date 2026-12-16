// @ts-check
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Module-boundary rules (ADR-001/005/006): business and AI layers may not reach into
 * persistence or concrete vendor/mock implementations directly — only via interfaces/factories.
 */
const restrict = (patterns) => ['error', { patterns }];

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      'no-console': 'error',
      eqeqeq: ['error', 'always'],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      'no-restricted-imports': restrict([
        {
          group: ['**/mock/**', '**/mock'],
          message: 'Import mock providers only via the provider factory.',
        },
        {
          group: ['../**/src/**', '../../src/**'],
          message: 'Use @hr/* module aliases across modules.',
        },
      ]),
    },
  },
  {
    files: ['src/ai-providers/**/*.ts', 'src/hris/**/*.ts'],
    rules: {
      'no-restricted-imports': restrict([
        {
          group: ['@hr/database', 'pg'],
          message: 'Provider layers must not access the database (ADR-005/006).',
        },
        { group: ['../../**'], message: 'Use @hr/* module aliases across modules.' },
      ]),
    },
  },
  {
    files: ['tests/**/*.ts', '**/factory.ts', '*.config.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
);
