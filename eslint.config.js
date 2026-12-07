import js from '@eslint/js'
import tsParser from '@typescript-eslint/parser'
import tsPlugin from '@typescript-eslint/eslint-plugin'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import prettierConfig from 'eslint-config-prettier'

export default [
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      // Linked git worktrees live here (see the worktree convention in the
      // working agreement). They are full checkouts of this same repo, so
      // without this every source file gets linted twice — and the second copy
      // is outside tsconfig's `include`, so the type-aware rules fail on it.
      '.claude/worktrees/**',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/vite.config.ts',
      // Config-time module: it resolves the app's display name from
      // @wolffm/catalogue for both vite.config.ts and vitest.config.ts. Ignored
      // alongside them because tsconfig's `include` is src-only, so typed
      // linting cannot resolve a file at the repo root.
      '**/app-name.ts',
      '**/vitest.config.ts',
      '**/server/**'
    ]
  },

  // -------------------------------------------------------------
  // Base TypeScript + React config
  // -------------------------------------------------------------
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        project: ['./tsconfig.json', './worker/tsconfig.json']
      },
      globals: {
        // Injected by vite's `define` from @wolffm/catalogue at config time — see
        // vite.config.ts. It is a build-time literal, so no-undef cannot see the
        // ambient declaration in src/globals.d.ts.
        __HADOKU_APP_NAME__: 'readonly',
        // Sanitize globals to remove keys with trailing whitespace (known globals package issue)
        ...Object.fromEntries(
          Object.entries(globals.browser).map(([key, value]) => [key.trim(), value])
        )
      }
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      'react-hooks': reactHooks
    },
    rules: {
      // Pull in all recommended + strict TS rules
      ...js.configs.recommended.rules,
      ...tsPlugin.configs['recommended'].rules,
      ...tsPlugin.configs['recommended-type-checked'].rules,
      ...tsPlugin.configs['stylistic-type-checked'].rules,

      // -----------------------------
      //     SENSIBLE STRICT RULES
      // -----------------------------

      // A hook called conditionally or after an early return breaks React's call-order
      // bookkeeping silently; exhaustive-deps stays off (hadoku_site#741).
      'react-hooks/rules-of-hooks': 'error',

      // Prevent sloppy code paths
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',

      // Avoid silent bugs
      '@typescript-eslint/no-unnecessary-condition': 'off', // Allow defensive null checks
      '@typescript-eslint/no-unnecessary-type-assertion': 'warn',
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],

      // Real-world strictness
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
      ],
      '@typescript-eslint/no-explicit-any': ['warn', { fixToUnknown: false }],
      '@typescript-eslint/no-non-null-assertion': 'off', // Allow ! after validation checks

      // Browser correctness
      'no-restricted-globals': ['error', 'event', 'fdescribe'],

      // Safer equality
      eqeqeq: ['error', 'always'],

      // Clean imports
      'no-unused-vars': 'off',
      'no-duplicate-imports': 'error',
      'no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],

      // Promises must be handled
      'no-void': ['error', { allowAsStatement: true }],

      // Allow console logs when intentional
      'no-console': 'off',

      // Allow intentional || for empty strings and falsy values
      '@typescript-eslint/prefer-nullish-coalescing': 'off',
      '@typescript-eslint/prefer-optional-chain': 'off'
    }
  },

  // -------------------------------------------------------------
  // PRETTIER OVERRIDES (must be last)
  // -------------------------------------------------------------
  prettierConfig
]
