//  @ts-check

import { tanstackConfig } from '@tanstack/eslint-config'

export default [
  ...tanstackConfig,
  {
    rules: {
      'import/no-cycle': 'off',
      'import/order': 'off',
      'sort-imports': 'off',
      '@typescript-eslint/array-type': 'off',
      '@typescript-eslint/require-await': 'off',
      'pnpm/json-enforce-catalog': 'off',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              // `regex` not `group`: ESLint's group matcher is gitignore-style where
              // '#' is a comment char, so '#/*' patterns are silently dropped.
              regex:
                '^#/(shared|ingest|retrieval|agent|evals|observability)/.+',
              message:
                'Import a domain through its public surface (e.g. "#/shared"), not its internals. See DECISIONS D8.',
            },
          ],
        },
      ],
    },
  },
  {
    ignores: ['eslint.config.js', 'prettier.config.js'],
  },
]
