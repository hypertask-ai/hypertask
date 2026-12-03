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
      assert.ok(ts.isNewExpression(call.arguments[0]));
      assert.equal(call.arguments[0].expression.text, "Error");
    }
  });
}
