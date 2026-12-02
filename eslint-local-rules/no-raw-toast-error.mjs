import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineText = readFileSync(new URL('./no-raw-toast-error-baseline.json', import.meta.url), 'utf8');
const baseline = JSON.parse(baselineText);
const TOAST_EXPORTS = new Set(['default', 'toast']);

function propertyName(member) {
  if (!member.computed && member.property.type === 'Identifier') return member.property.name;
  if (member.computed && member.property.type === 'Literal') return member.property.value;
  return undefined;
}

export const noRawToastErrorRule = {
  meta: {
    type: 'problem', schema: [],
    messages: { notifyError: 'Raw toast.error hides failures from tracking. Call notifyError(error, { action, fallback }) from @/lib/errors/userError: it shows the popup, sorts the error into user, transient or bug, and reports bugs.' },
  },
  create(context) {
    const toastNames = new Set(['toast']);
    const namespaces = new Set();
    const calls = [];
    const isToast = (node) => node.type === 'Identifier'
      ? toastNames.has(node.name)
      : node.type === 'MemberExpression' && node.object.type === 'Identifier' && namespaces.has(node.object.name) && TOAST_EXPORTS.has(propertyName(node));
    return {
      ImportDeclaration(node) {
        if (node.source.value !== 'react-hot-toast') return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportNamespaceSpecifier') namespaces.add(specifier.local.name);
          else if (specifier.type === 'ImportDefaultSpecifier' || TOAST_EXPORTS.has(specifier.imported.name ?? specifier.imported.value)) toastNames.add(specifier.local.name);
        }
      },
      'CallExpression[callee.type="MemberExpression"]'(node) { if (propertyName(node.callee) === 'error') calls.push(node); },
      'Program:exit'() {
        const filename = path.relative(root, context.filename).split(path.sep).join('/');
        const allowance = baseline[filename] ?? 0;
        const raw = calls.filter((node) => isToast(node.callee.object)).sort((a, b) => a.range[0] - b.range[0]);
        for (const node of raw.slice(allowance)) context.report({ node, messageId: 'notifyError' });
      },
    };
  },
};

export const noRawToastErrorLintConfig = {
  files: ['src/**/*.{ts,tsx,js,jsx}'],
  ignores: ['src/lib/errors/userError.ts'],
  plugins: { 'no-raw-toast-error': {
    meta: { name: 'no-raw-toast-error', version: createHash('sha256').update(readFileSync(new URL(import.meta.url))).update(baselineText).digest('hex') },
    rules: { notifyError: noRawToastErrorRule },
  } },
  rules: { 'no-raw-toast-error/notifyError': 'error' },
};
