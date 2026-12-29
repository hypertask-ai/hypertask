const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const kanban = "src/components/PageComponents/Kanban/";
const cases = [
  ["KanbanHomepageComponents/Homepage.tsx", "save-column-order", "Column order could not be saved"],
  ["KanbanHomepageComponents/Homepage.tsx", "delete-task", "Unable to delete task"],
  ["TableView/useTableActions.ts", "update-task-timer", "Unable to update timer"],
  ["TableView/useTableActions.ts", "archive-task", "Unable to archive task"],
  ["TableView/useTableActions.ts", "update-starred-task", "Unable to update starred task"],
  ["TableView/useTableActions.ts", "archive-task-notifications", "Unable to archive notifications"],
  ["TableView/useTableState.ts", "open-task-board-assign", "Unable to open assign for this task's board"],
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

for (const [file, action, fallback] of cases) {
  test(`${action} routes the original failure and fallback through the shared handler`, () => {
    const filename = kanban + file;
    const source = ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");
    const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "error");
    assert.equal(rawErrors.length, 0, "no error path bypasses notifyError");
    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    const matching = calls.filter((call) => descendants(call.arguments[1], (node) => ts.isStringLiteral(node) && node.text === fallback).length > 0);
    assert.equal(matching.length, 1, "routes this popup through notifyError exactly once");
    const call = matching[0];
    assert.ok(ts.isObjectLiteralExpression(call.arguments[1]));
    const options = Object.fromEntries(call.arguments[1].properties.map((property) => {
      assert.ok(ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer));
      return [property.name.text, property.initializer.text];
    }));
    assert.deepEqual(options, { action, fallback });
    let enclosing = call.parent;
    while (enclosing && !ts.isCatchClause(enclosing)) enclosing = enclosing.parent;
    if (enclosing) {
      assert.ok(ts.isIdentifier(call.arguments[0]));
      assert.equal(call.arguments[0].text, enclosing.variableDeclaration.name.text, "preserves the caught error");
    } else {
      assert.equal(file, "TableView/useTableState.ts");
      const error = call.arguments[0];
      assert.ok(ts.isConditionalExpression(error));
      assert.ok(ts.isBinaryExpression(error.condition));
      assert.equal(error.condition.operatorToken.kind, ts.SyntaxKind.AmpersandAmpersandToken);
      assert.ok(ts.isIdentifier(error.condition.left));
      assert.equal(error.condition.left.text, "assignProjectError");
      assert.ok(ts.isIdentifier(error.condition.right));
      assert.equal(error.condition.right.text, "assignProjectQueryError");
      assert.ok(ts.isIdentifier(error.whenTrue));
      assert.equal(error.whenTrue.text, "assignProjectQueryError");
      assert.ok(ts.isNewExpression(error.whenFalse));
      assert.equal(error.whenFalse.expression.text, "Error");
      assert.equal(error.whenFalse.arguments.length, 1);
      assert.ok(ts.isStringLiteral(error.whenFalse.arguments[0]));
      assert.equal(error.whenFalse.arguments[0].text, "Task board unavailable");
    }
  });
}

test("timer request errors preserve HTTP status and response data even for non-JSON responses", () => {
  const filename = "src/hooks/Task Detail/useTimeTracking.ts";
  const source = ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const request = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "requestJson");
  assert.ok(request, "finds the real timer request helper");
  const data = descendants(request, (node) => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "data")[0];
  assert.ok(data && ts.isAwaitExpression(data.initializer));
  const parse = data.initializer.expression;
  assert.ok(ts.isCallExpression(parse) && ts.isPropertyAccessExpression(parse.expression));
  assert.equal(parse.expression.name.text, "catch");
  const json = parse.expression.expression;
  assert.ok(ts.isCallExpression(json) && ts.isPropertyAccessExpression(json.expression));
  assert.ok(ts.isIdentifier(json.expression.expression));
  assert.equal(json.expression.expression.text, "response");
  assert.equal(json.expression.name.text, "json");
  assert.ok(ts.isArrowFunction(parse.arguments[0]));
  const fallbackReturns = descendants(parse.arguments[0].body, ts.isReturnStatement);
  assert.equal(fallbackReturns.length, 1);
  assert.equal(fallbackReturns[0].expression?.kind, ts.SyntaxKind.NullKeyword, "non-JSON bodies cannot mask the HTTP error");
  const failure = request.body.statements.find(ts.isIfStatement);
  assert.ok(failure && ts.isPrefixUnaryExpression(failure.expression));
  assert.equal(failure.expression.operator, ts.SyntaxKind.ExclamationToken);
  assert.ok(ts.isPropertyAccessExpression(failure.expression.operand));
  assert.equal(failure.expression.operand.expression.text, "response");
  assert.equal(failure.expression.operand.name.text, "ok");
  const throws = descendants(failure.thenStatement, ts.isThrowStatement);
  assert.equal(throws.length, 1);
  const error = throws[0].expression;
  assert.ok(ts.isCallExpression(error) && ts.isPropertyAccessExpression(error.expression));
  assert.equal(error.expression.expression.text, "Object");
  assert.equal(error.expression.name.text, "assign");
  assert.ok(ts.isNewExpression(error.arguments[0]));
  assert.equal(error.arguments[0].expression.text, "Error");
  assert.ok(ts.isObjectLiteralExpression(error.arguments[1]));
  const metadata = Object.fromEntries(error.arguments[1].properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property));
    return [property.name.text, property.initializer];
  }));
  assert.ok(metadata.response && ts.isObjectLiteralExpression(metadata.response));
  const responseStatus = metadata.response.properties.find((property) => property.name.text === "status");
  assert.ok(responseStatus && ts.isPropertyAssignment(responseStatus));
  for (const status of [metadata.status, responseStatus.initializer]) {
    assert.ok(status && ts.isPropertyAccessExpression(status));
    assert.ok(ts.isIdentifier(status.expression));
    assert.equal(status.expression.text, "response");
    assert.equal(status.name.text, "status");
  }
  assert.ok(metadata.response.properties.some((property) => ts.isShorthandPropertyAssignment(property) && property.name.text === "data"), "preserves the parsed response body");
});
