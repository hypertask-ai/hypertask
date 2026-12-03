const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { loadModule, root } = require("./helpers/loadModule.cjs");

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
  test(`${action} keeps its popup copy and reports unexpected failures as handled`, () => {
    const filename = kanban + file;
    const source = ts.createSourceFile(filename, fs.readFileSync(path.join(root, filename), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const imports = source.statements.filter(ts.isImportDeclaration);
    const handlerImport = imports.find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");
    const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.expression.getText(source) === "toast" && node.expression.name.text === "error");
    assert.equal(rawErrors.length, 0, "no error path bypasses notifyError");
    const handlers = descendants(source, (node) => ts.isCatchClause(node) || ts.isIfStatement(node));
    const handler = handlers.find((node) => {
      const block = ts.isCatchClause(node) ? node.block : node.thenStatement;
      return ts.isBlock(block) && descendants(block, (child) => ts.isStringLiteral(child) && child.text === fallback).length > 0;
    });
    assert.ok(handler, "finds the popup failure branch");
    const block = ts.isCatchClause(handler) ? handler.block : handler.thenStatement;
    const toasts = [];
    const reports = [];
    const calls = [];
    const { notifyError } = loadModule("src/lib/errors/userError.ts", {
      "react-hot-toast": { default: { error: (message) => toasts.push(message) } },
      "@/lib/telemetry/reportClientError": { reportClientError: (report) => reports.push(report) },
    });
    const error = Object.assign(new Error("Internal database failure"), { response: { status: 500 } });
    const scope = {
      [binding.name.text]: (caught, options) => { calls.push({ caught, options }); return notifyError(caught, options); },
      console: { log() {} },
      task: { id: 42 },
      setExcludedTaskIds: (update) => update(new Set([42])),
      setAssignTask() {},
    };
    if (ts.isCatchClause(handler) && handler.variableDeclaration) scope[handler.variableDeclaration.name.text] = error;
    const code = ts.transpileModule(block.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function(...Object.keys(scope), code)(...Object.values(scope));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].options, { action, fallback });
    if (ts.isCatchClause(handler)) assert.equal(calls[0].caught, error, "preserves the original error");
    else assert.ok(calls[0].caught instanceof Error);
    assert.deepEqual(toasts, [fallback]);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].reportSource, "handled");
    assert.equal(reports[0].extra.action, action);
    assert.equal(reports[0].stack, calls[0].caught.stack);
  });
}
