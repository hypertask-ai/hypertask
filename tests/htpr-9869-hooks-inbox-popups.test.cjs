const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = [
  "src/hooks/Kanban/useArchiveColumn.ts",
  "src/hooks/Homepage/Views/useViewOrderActions.ts",
  "src/hooks/Calendar/useCalendarTaskActions.ts",
  "src/components/notifications/InboxZeroSheet.tsx",
  "src/app/my-tasks/MyTasksQuickAdd.tsx",
  "src/components/RTE/useTaskDetailEditorEvents.tsx",
  "src/app/agents/chat/useAgentChatSend.ts",
  "src/app/agents/[agentId]/useAgentDetailLifecycle.ts",
];

function descendants(node, predicate) {
  const found = [];
  function visit(child) {
    if (predicate(child)) found.push(child);
    ts.forEachChild(child, visit);
  }
  visit(node);
  return found;
}

function parse(filename) {
  const kind = filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, kind);
}

function optionsOf(objectLiteral) {
  return Object.fromEntries(objectLiteral.properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property), "notifyError options are plain assignments");
    return [property.name.text, property.initializer];
  }));
}

function caughtName(call) {
  for (let node = call.parent; node; node = node.parent) {
    if (ts.isCatchClause(node)) return node.variableDeclaration?.name.text ?? null;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {
      const owner = node.parent;
      const catchCallback = ts.isCallExpression(owner) && ts.isPropertyAccessExpression(owner.expression) && owner.expression.name.text === "catch";
      return catchCallback ? node.parameters[0]?.name.text ?? null : undefined;
    }
  }
  return undefined;
}

function carriesStatus(error, options) {
  if (options.status) return true;
  if (!error || !ts.isObjectLiteralExpression(error)) return false;
  return error.properties.some((property) => ts.isPropertyAssignment(property) && property.name.text === "status");
}

for (const filename of files) {
  test(`${filename} routes every error popup through notifyError`, () => {
    const source = parse(filename);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");

    const rawToasts = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast"
      && ["error", "promise"].includes(node.expression.name.text));
    assert.equal(rawToasts.length, 0, "no toast.error or toast.promise bypasses notifyError");

    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    assert.equal(calls.length, filename === "src/components/RTE/useTaskDetailEditorEvents.tsx" ? 5 : 3, "every former raw error popup now uses notifyError");

    for (const call of calls) {
      const [error, rawOptions] = call.arguments;
      assert.ok(rawOptions && ts.isObjectLiteralExpression(rawOptions), "passes an options object");
      const options = optionsOf(rawOptions);
      assert.ok(options.action && ts.isStringLiteral(options.action) && /^[a-z]+(-[a-z]+)*$/.test(options.action.text), "names a kebab-case action");
      assert.ok(options.fallback, "keeps a plain fallback message");
      const caught = caughtName(call);
      if (caught) {
        assert.ok(ts.isIdentifier(error), `${options.action.text} passes the caught error`);
        assert.equal(error.text, caught, `${options.action.text} preserves the caught error`);
      } else {
        const userBucket = options.bucket && ts.isStringLiteral(options.bucket) && options.bucket.text === "user";
        assert.ok(userBucket || carriesStatus(error, options), `${options.action.text} marks expected validation as a user error or carries HTTP status`);
      }
    }
  });
}
