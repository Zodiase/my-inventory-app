import { createRequire } from 'node:module';
const require = createRequire(new URL('../../meteor-app/package.json', import.meta.url));
const parser = require('@typescript-eslint/parser');
export default [
    {
        files: ['**/*.{ts,mts,mjs,cjs}'],
        languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
        rules: {
            'no-debugger': 'error',
            'no-dupe-args': 'error',
            'no-dupe-keys': 'error',
            'no-unreachable': 'error',
            'constructor-super': 'error',
            'valid-typeof': 'error',
            'no-constant-condition': 'error',
        },
    },
];
