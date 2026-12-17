const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = {
  "src/lib/contexts/Kanban/BulkSelectionContext.tsx": 6,
  "src/app/my-tasks/MyTasks.tsx": 2,
  "src/app/my-tasks/useMyTasksViewActions.ts": 4,
  "src/lib/contexts/MyTasks/BulkSelectionContext.tsx": 5,
  "src/components/AI_CHAT/chatHeaderHelpers.ts": 3,
  "src/hooks/MultiPages/AIChat/aiChatSend.ts": 4,
  "src/hooks/MultiPages/Tasks/useHyperMention.ts": 5,
};

function descendants(node, predicate) {
  const found = [];
  function visit(child) {
    if (predicate(child)) found.push(child);
    ts.forEachChild(child, visit);
  }
  if (node) visit(node);
  return found;
}

function parse(filename) {
  const kind = filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, kind);
}

function propertiesOf(objectLiteral) {
  return Object.fromEntries(objectLiteral.properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property), "notifyError options are plain assignments");
    return [property.name.text, property.initializer];
  }));
}

function caughtName(call) {
  for (let node = call.parent; node; node = node.parent) {
    if (ts.isCatchClause(node)) return node.variableDeclaration?.name.text;
    if (!ts.isFunctionLike(node)) continue;
    const owner = node.parent;
    const isCatchCallback = ts.isCallExpression(owner) && ts.isPropertyAccessExpression(owner.expression) && owner.expression.name.text === "catch";
    const isErrorCallback = ts.isPropertyAssignment(owner) && owner.name.text === "onError";
    return isCatchCallback || isErrorCallback ? node.parameters[0]?.name.text : undefined;
  }
  return undefined;
}

function carriesHttpStatus(error) {
  return descendants(error, (node) => ts.isPropertyAssignment(node) && node.name.text === "status"
    && ts.isPropertyAccessExpression(node.initializer) && node.initializer.name.text === "status").length > 0;
}

for (const [filename, expected] of Object.entries(files)) {
  test(`${filename} routes every error popup through notifyError`, () => {
    const source = parse(filename);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    assert.ok(handlerImport.importClause.namedBindings.elements.some((node) => node.name.text === "notifyError"), "imports notifyError");
    const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "error");
    assert.equal(rawErrors.length, 0, "no error path bypasses notifyError");
    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "notifyError");
    assert.equal(calls.length, expected);
    for (const call of calls) {
      const where = `${filename}:${source.getLineAndCharacterOfPosition(call.getStart()).line + 1}`;
      assert.ok(ts.isObjectLiteralExpression(call.arguments[1]), where);
      const options = propertiesOf(call.arguments[1]);
      assert.ok(ts.isStringLiteral(options.action) && /^[a-z]+(-[a-z]+)*$/.test(options.action.text), `${where} names a kebab-case action`);
      assert.ok(options.fallback, `${where} keeps a plain fallback`);
      const caught = caughtName(call);
      if (caught) {
        assert.ok(ts.isIdentifier(call.arguments[0]), `${where} passes the caught error`);
        assert.equal(call.arguments[0].text, caught, `${where} preserves the caught error`);
        assert.deepEqual(Object.keys(options).sort(), ["action", "fallback"], `${where} lets the handler classify real failures`);
      } else {
        const userGuidance = options.bucket && ts.isStringLiteral(options.bucket) && options.bucket.text === "user";
        assert.ok(userGuidance || carriesHttpStatus(call.arguments[0]), `${where} marks expected guidance as user or carries the HTTP status`);
      }
    }
  });
}

test("My Tasks view requests keep the HTTP status and body on thrown errors", () => {
  const sources = ["src/app/my-tasks/MyTasks.tsx", "src/app/my-tasks/useMyTasksViewActions.ts"].map(parse);
  const helper = sources.flatMap((source) => descendants(source, (node) => ts.isVariableDeclaration(node) && node.name.text === "responseError"))[0];
  assert.ok(helper && ts.isArrowFunction(helper.initializer), "defines the response error helper");
  const assign = descendants(helper.initializer, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && node.expression.expression.text === "Object" && node.expression.name.text === "assign")[0];
  assert.ok(assign, "attaches metadata to the thrown error");
  assert.ok(carriesHttpStatus(assign.arguments[1]), "carries response.status");
  assert.ok(descendants(assign.arguments[1], (node) => ts.isShorthandPropertyAssignment(node) && node.name.text === "data").length > 0, "carries the response body");
  const throws = sources.flatMap((source) => descendants(source, (node) => ts.isThrowStatement(node) && ts.isAwaitExpression(node.expression)
    && ts.isCallExpression(node.expression.expression) && node.expression.expression.expression.text === "responseError"));
  assert.equal(throws.length, 4, "every failed view or refresh request throws the status-carrying error");
});
