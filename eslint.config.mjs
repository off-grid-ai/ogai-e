// One lint config for every JS/TS package in the repo. Typed rules run on each package's src (its own tsconfig);
// tests and scripts (.mjs) get the untyped set. Noisy rules start as warnings and ratchet to errors: never loosen
// a rule to land a change.
import js from '@eslint/js';
import sonarjs from 'eslint-plugin-sonarjs';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.build/**',
      '**/coverage/**',
      'engines/**',
      'benchmarks/**',
      'swift/**',
      'kotlin/**',
      'python/**',
      '**/ogai-router.js',
      // A React Native app with its own toolchain (Metro, Gradle, CocoaPods); its RN types are not in the workspace.
      'packages/react-native/example/**'
    ]
  },
  js.configs.recommended,
  sonarjs.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // Ratchet: warn today, error once the backlog is zero.
      'sonarjs/cognitive-complexity': ['warn', 20],
      'sonarjs/todo-tag': 'off',
      'sonarjs/no-nested-conditional': 'warn',
      'sonarjs/no-nested-functions': 'warn'
    }
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['packages/*/*.config.ts'] },
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'warn',
      '@typescript-eslint/switch-exhaustiveness-check': 'error'
    }
  },
  {
    files: ['**/test/**', '**/*.test.*', 'scripts/**'],
    rules: {
      'sonarjs/no-hardcoded-ip': 'off',
      'sonarjs/no-clear-text-protocols': 'off',
      'sonarjs/publicly-writable-directories': 'off',
      'sonarjs/os-command': 'off',
      'sonarjs/no-os-command-from-path': 'off'
    }
  }
);
