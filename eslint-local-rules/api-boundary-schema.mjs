import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineText = readFileSync(new URL('./api-boundary-schema-baseline.json', import.meta.url), 'utf8');
const baseline = JSON.parse(baselineText);

const PARSER_CALLS = new Set(['parseJson', 'parseBody', 'parseRequestBody', 'readJsonBody']);
const SCHEMA_IMPORT = /schema|validation|parse/i;

export const apiBoundarySchemaRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      parseJson: 'Parse request JSON at the API boundary with a Zod schema (.safeParse) instead of trusting raw req.json().',
    },
  },
  create(context) {
    const jsonCalls = [];
    let hasSchemaParser = false;
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (typeof source !== 'string') return;
        if (source === 'zod' || SCHEMA_IMPORT.test(source)) hasSchemaParser = true;
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === 'MemberExpression') {
          const property = callee.property;
          if (property.type !== 'Identifier') return;
          if (
            property.name === 'json' &&
            callee.object.type === 'Identifier' &&
            (callee.object.name === 'req' || callee.object.name === 'request')
          ) {
            jsonCalls.push(node);
          }
          if (property.name === 'safeParse' || property.name === 'parse') hasSchemaParser = true;
          return;
        }
        if (callee.type === 'Identifier' && PARSER_CALLS.has(callee.name)) hasSchemaParser = true;
      },
      'Program:exit'() {
        if (jsonCalls.length === 0 || hasSchemaParser) return;
        const filename = path.relative(root, context.filename).split(path.sep).join('/');
        const allowance = baseline[filename] ?? 0;
        for (const node of jsonCalls.sort((a, b) => a.range[0] - b.range[0]).slice(allowance)) {
          context.report({ node, messageId: 'parseJson' });
        }
      },
    };
  },
};

export const apiBoundarySchemaLintConfig = {
  files: ['src/app/api/**/route.{ts,tsx}'],
  plugins: { 'api-boundary-schema': {
    meta: { name: 'api-boundary-schema', version: createHash('sha256').update(readFileSync(new URL(import.meta.url))).update(baselineText).digest('hex') },
    rules: { 'require-parsed-json': apiBoundarySchemaRule },
  } },
  rules: { 'api-boundary-schema/require-parsed-json': 'error' },
};
