import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineText = readFileSync(new URL('./no-raw-toast-error-baseline.json', import.meta.url), 'utf8');
const baseline = JSON.parse(baselineText);

export const noRawToastErrorRule = {
  meta: {
    type: 'problem', schema: [],
    messages: { notifyError: 'Raw toast.error hides failures from tracking. Call notifyError(error, { action, fallback }) from @/lib/errors/userError: it shows the popup, sorts the error into user, transient or bug, and reports bugs.' },
  },
  create(context) {
    const nodes = [];
    return {
      'CallExpression[callee.type="MemberExpression"][callee.object.name="toast"][callee.property.name="error"]'(node) { nodes.push(node); },
      'Program:exit'() {
        const filename = path.relative(root, context.filename).split(path.sep).join('/');
        const allowance = baseline[filename] ?? 0;
        for (const node of nodes.sort((a, b) => a.range[0] - b.range[0]).slice(allowance)) context.report({ node, messageId: 'notifyError' });
      },
    };
  },
};

export const noRawToastErrorLintConfig = {
  files: ['src/**/*.{ts,tsx}'],
  ignores: ['src/lib/errors/userError.ts'],
  plugins: { 'no-raw-toast-error': {
    meta: { name: 'no-raw-toast-error', version: createHash('sha256').update(readFileSync(new URL(import.meta.url))).update(baselineText).digest('hex') },
    rules: { notifyError: noRawToastErrorRule },
  } },
  rules: { 'no-raw-toast-error/notifyError': 'error' },
};
