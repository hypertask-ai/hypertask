import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineText = readFileSync(new URL('./api-boundary-schema-baseline.json', import.meta.url), 'utf8');
const baseline = JSON.parse(baselineText);

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const REQUEST_NAMES = new Set(['req', 'request']);
const SCHEMA_METHODS = new Set(['parse', 'safeParse', 'parseAsync', 'safeParseAsync']);
const NON_SCHEMA_OBJECTS = new Set(['JSON', 'Date', 'URL', 'Number']);
const BODY_PARSERS = new Set(['parseJson', 'parseBody', 'parseRequestBody', 'readJsonBody']);
const NAMED_PARSER = /^(?:parse|validate)(?!Int$|Float$)[A-Z]/;
const FUNCTION_TYPE = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
const WRAPPER_TYPE = /^(?:TS(?:As|Satisfies|NonNull)Expression|ChainExpression|AwaitExpression)$/;

function unwrap(node) {
  let value = node;
  while (value && WRAPPER_TYPE.test(value.type)) value = value.expression ?? value.argument;
  return value;
}

function memberName({ computed, property }) {
  return computed ? property.value : property.name;
}

function contains(outer, inner) {
  return outer.range[0] <= inner.range[0] && inner.range[1] <= outer.range[1];
}

function analyzeRoute({ ast, scopeManager, visitorKeys }) {
  const references = scopeManager.scopes.flatMap((scope) => scope.references);
  const variableOf = new Map(references.map((reference) => [reference.identifier, reference.resolved]));

  const walk = (node, visit) => {
    visit(node);
    for (const key of visitorKeys[node.type] ?? []) {
      for (const child of [node[key]].flat()) if (child) walk(child, visit);
    }
  };

  const functionsFrom = (node, seen = new Set()) => {
    const value = unwrap(node);
    if (!value || seen.has(value)) return [];
    seen.add(value);
    if (FUNCTION_TYPE.test(value.type)) return [value];
    if (value.type === 'CallExpression') return value.arguments.flatMap((argument) => functionsFrom(argument, seen));
    if (value.type !== 'Identifier') return [];
    const definition = variableOf.get(value)?.defs[0];
    if (definition?.type === 'Variable') return functionsFrom(definition.node.init, seen);
    return definition?.type === 'FunctionName' ? [definition.node] : [];
  };

  const handlers = ast.body.filter((node) => node.type === 'ExportNamedDeclaration' && !node.source).flatMap(({ declaration, specifiers }) => {
    if (declaration?.type === 'FunctionDeclaration') return HTTP_METHODS.has(declaration.id.name) ? [[declaration]] : [];
    const bindings = declaration?.type === 'VariableDeclaration'
      ? declaration.declarations.map(({ id, init }) => [id.name, init])
      : specifiers.map(({ exported, local }) => [exported.name ?? exported.value, local]);
    return bindings.filter(([name]) => HTTP_METHODS.has(name)).map(([, value]) => functionsFrom(value));
  });

  const requestVariables = new Set(handlers.flat().flatMap((handler) => {
    const parameter = handler.params[0]?.left ?? handler.params[0];
    return scopeManager.getDeclaredVariables(handler).filter((variable) => variable.defs[0].name === parameter);
  }));
  const isRequest = (node) => node?.type === 'Identifier' &&
    (REQUEST_NAMES.has(node.name) || requestVariables.has(variableOf.get(node)));

  const calls = [];
  const functions = [];
  walk(ast, (node) => {
    if (node.type === 'CallExpression') calls.push(node);
    if (FUNCTION_TYPE.test(node.type)) functions.push(node);
  });
  const jsonCalls = calls.filter(({ callee }) =>
    callee.type === 'MemberExpression' && memberName(callee) === 'json' && isRequest(unwrap(callee.object)));

  const carriesBody = (node, seen = new Set()) => {
    const value = unwrap(node);
    if (value.type === 'MemberExpression' || seen.has(value)) return false;
    seen.add(value);
    if (value.type !== 'Identifier') return jsonCalls.some((call) => contains(value, call));
    return (variableOf.get(value)?.references ?? []).some(({ identifier, writeExpr }) =>
      writeExpr && /^(?:VariableDeclarator|AssignmentExpression)$/.test(identifier.parent.type) && carriesBody(writeExpr, seen));
  };

  const validators = calls.filter(({ callee, arguments: values }) => {
    if (callee.type === 'MemberExpression') {
      const object = unwrap(callee.object);
      const objectName = object.type === 'MemberExpression' ? memberName(object) : object.name;
      return SCHEMA_METHODS.has(memberName(callee)) && !NON_SCHEMA_OBJECTS.has(objectName);
    }
    if (callee.type !== 'Identifier') return false;
    return BODY_PARSERS.has(callee.name) || (NAMED_PARSER.test(callee.name) && values.some((value) => carriesBody(value)));
  });

  const reach = (roots) => {
    const reached = new Set(roots);
    for (const current of reached) {
      walk(current, (node) => {
        if (node.type === 'Identifier') for (const helper of functionsFrom(node)) reached.add(helper);
      });
    }
    return [...reached];
  };
  const covers = (scope, call) => scope.some((node) => contains(node, call));
  const handlerScopes = handlers.map(reach);

  return jsonCalls.filter((call) => {
    const owners = handlerScopes.filter((scope) => covers(scope, call));
    if (!owners.length) owners.push(reach(functions.filter((node) => contains(node, call)).slice(0, 1)));
    return owners.some((scope) => !validators.some((validator) => covers(scope, validator)));
  });
}

export const apiBoundarySchemaRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      parseJson: 'Parse request JSON at the API boundary with a Zod schema (.safeParse) instead of trusting raw req.json().',
    },
  },
  create(context) {
    return {
      'Program:exit'() {
        const unparsed = analyzeRoute(context.sourceCode);
        const filename = path.relative(root, context.filename).split(path.sep).join('/');
        for (const node of unparsed.sort((a, b) => a.range[0] - b.range[0]).slice(baseline[filename] ?? 0)) {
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
