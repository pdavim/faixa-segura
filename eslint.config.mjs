import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';
import * as espree from 'espree';
import { transformSync } from 'esbuild';

/**
 * Lightweight esbuild -> Espree AST adapter so ESLint 10 can enforce
 * architectural AST rules (`FS3-006` ban on raw `fetch('/api/...')`) across `.ts`/`.tsx` client modules.
 */
const tsEspreeParser = {
  meta: {
    name: 'faixasegura-ts-espree-parser',
    version: '1.0.0',
  },
  parse(code, options) {
    const filePath = options?.filePath || 'module.tsx';
    const isTsx = filePath.endsWith('.tsx');
    const transformed = transformSync(code, {
      loader: isTsx ? 'tsx' : 'ts',
      jsx: 'preserve',
      format: 'esm',
      target: 'esnext',
      sourcefile: filePath,
    });
    return espree.parse(transformed.code, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
      loc: true,
      range: true,
      tokens: true,
      comment: true,
    });
  },
};

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', '.playwright-cli/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/lib/authenticatedApiClient.ts',
      'src/server/**/*',
      'src/**/*.test.ts',
    ],
    languageOptions: {
      parser: tsEspreeParser,
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.name='fetch'][arguments.0.type='Literal'][arguments.0.value=/^\\/api\\//]",
          message:
            'FS3-006: Proibido usar fetch("/api/...") direto no cliente. Utilize authFetch() de src/lib/authenticatedApiClient.ts.',
        },
        {
          selector: "CallExpression[callee.name='fetch'][arguments.0.type='TemplateLiteral'][arguments.0.quasis.0.value.raw=/^\\/api\\//]",
          message:
            'FS3-006: Proibido usar fetch(`/api/...`) direto no cliente. Utilize authFetch() de src/lib/authenticatedApiClient.ts.',
        },
      ],
    },
  },
];
