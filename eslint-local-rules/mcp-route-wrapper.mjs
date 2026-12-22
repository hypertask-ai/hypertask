import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const OPERATIONS = '@/lib/mcp/operations/';

const unwrap = node => (node && /^TS(As|Satisfies|NonNull)Expression$|^TSTypeAssertion$/.test(node.type) ? unwrap(node.expression) : node);
const isWrapCall = node => node?.type === 'CallExpression' && unwrap(node.callee)?.type === 'Identifier' && unwrap(node.callee).name === 'wrapMcpRoute';

function ownReturns(node, found = []) {
  if (node.type === 'ReturnStatement') found.push(node.argument);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (typeof child?.type === 'string' && !/Function/.test(child.type)) ownReturns(child, found);
    }
  }
  return found;
}

function isWrapped(node, bindings, seen = new Set()) {
  const value = unwrap(node);
  if (!value || seen.has(value)) return false;
  seen.add(value);
  if (isWrapCall(value)) return true;
  if (value.type === 'Identifier') {
    const binding = bindings.get(value.name);
    if (binding?.type === 'ImportSpecifier') return binding.parent.source.value.startsWith(OPERATIONS) && METHODS.has(binding.imported.name);
    return Boolean(binding) && isWrapped(binding, bindings, seen);
  }
  if (value.type === 'FunctionDeclaration' || value.type === 'FunctionExpression' || value.type === 'ArrowFunctionExpression') {
    const returns = value.body.type === 'BlockStatement' ? ownReturns(value.body) : [value.body];
    return returns.length > 0 && returns.every(result => unwrap(result)?.type === 'CallExpression' && isWrapCall(unwrap(unwrap(result).callee)));
  }
  return false;
}

function propertyValue(object, name) {
  const property = unwrap(object)?.type === 'ObjectExpression' && unwrap(object).properties.find(item => item.type === 'Property' && (item.key.name ?? item.key.value) === name);
  return property ? property.value : null;
}

export const mcpRouteWrapperRule = {
  meta: {
    type: 'problem', schema: [],
    messages: { wrapped: 'MCP handler {{name}} must be wrapMcpRoute(handler) from @/lib/mcp/routeWrapper, or re-export {{name}} from @/lib/mcp/operations/**.' },
  },
  create(context) {
    const bindings = new Map();
    const report = (node, name) => context.report({ node, messageId: 'wrapped', data: { name } });
    return {
      Program(program) {
        for (const statement of program.body) {
          const declaration = statement.type.startsWith('Export') && statement.declaration ? statement.declaration : statement;
          if (declaration.type === 'ImportDeclaration') for (const specifier of declaration.specifiers) bindings.set(specifier.local.name, specifier);
          if (declaration.type === 'FunctionDeclaration' && declaration.id) bindings.set(declaration.id.name, declaration);
          if (declaration.type !== 'VariableDeclaration') continue;
          for (const declarator of declaration.declarations) {
            if (declarator.id.type === 'Identifier') bindings.set(declarator.id.name, declarator.init);
            if (declarator.id.type === 'ObjectPattern') for (const property of declarator.id.properties) {
              if (property.type === 'Property' && property.value.type === 'Identifier') bindings.set(property.value.name, propertyValue(declarator.init, property.key.name ?? property.key.value));
            }
          }
        }
      },
      ExportNamedDeclaration(node) {
        const declaration = node.declaration;
        const check = (target, name) => METHODS.has(name) && !isWrapped({ type: 'Identifier', name: target.name }, bindings) && report(target, name);
        if (declaration?.type === 'FunctionDeclaration' && declaration.id) check(declaration.id, declaration.id.name);
        if (declaration?.type === 'VariableDeclaration') for (const declarator of declaration.declarations) {
          const names = declarator.id.type === 'ObjectPattern' ? declarator.id.properties.map(property => property.value) : [declarator.id];
          for (const name of names) if (name?.type === 'Identifier') check(name, name.name);
        }
        for (const specifier of node.specifiers) {
          const name = specifier.exported.name ?? specifier.exported.value;
          const local = specifier.local.name ?? specifier.local.value;
          if (!node.source) check(specifier.local, name);
          else if (METHODS.has(name) && !(node.source.value.startsWith(OPERATIONS) && METHODS.has(local))) report(specifier, name);
        }
      },
      ExportAllDeclaration(node) {
        if (!node.source.value.startsWith(OPERATIONS)) report(node, '*');
      },
    };
  },
};

export const mcpRouteWrapperLintConfig = {
  files: ['src/app/api/mcp/**/*.{ts,tsx,js,mjs,cjs}', 'src/lib/mcp/operations/**/*.{ts,tsx,js,mjs,cjs}'],
  plugins: { 'mcp-route-wrapper': {
    meta: { name: 'mcp-route-wrapper', version: createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex') },
    rules: { wrapped: mcpRouteWrapperRule },
  } },
  rules: { 'mcp-route-wrapper/wrapped': 'error' },
};
