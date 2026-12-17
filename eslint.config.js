import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Pure packages (CLAUDE.md golden rule 2): inject clock/RNG, no host globals, no locale-sensitive APIs.
const PURE_SRC = ['packages/schema/src/**/*.ts', 'packages/core/src/**/*.ts', 'packages/noosphere/src/**/*.ts', 'packages/generators/src/**/*.ts', 'packages/dq/src/**/*.ts'];

const msg = (what) => `${what} is banned in pure packages (determinism/purity, see docs/ARCHITECTURE.md §3).`;

export default tseslint.config(
  { ignores: ['**/dist/**', '**/dist-integration/**', '**/.vscode-test/**', '**/node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: PURE_SRC,
    rules: {
      'no-restricted-globals': [
        'error',
        ...['Intl', 'setTimeout', 'setInterval', 'setImmediate', 'crypto', 'process', 'Buffer'].map((name) => ({
          name,
          message: msg(name),
        })),
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "MemberExpression[object.name='Date'][property.name='now']", message: msg('Date.now()') },
        { selector: "NewExpression[callee.name='Date']", message: msg('new Date()') },
        { selector: "CallExpression[callee.name='Date']", message: msg('Date()') },
        { selector: "MemberExpression[object.name='Math'][property.name='random']", message: msg('Math.random()') },
        { selector: "MemberExpression[property.name='localeCompare']", message: msg('localeCompare') },
        { selector: 'MemberExpression[property.name=/^toLocale/]', message: msg('toLocale*') },
      ],
    },
  },
);
