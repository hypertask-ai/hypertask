const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const cases = {
  "boardCommandActions.ts": [
    ["set-recurrence", "Could not update the repeat rule", "catch"],
    ["save-task-template", "Could not save the template", "catch"],
    ["open-task-template", "Could not find an open column for this task", "user"],
    ["generate-status-update", "Could not generate the status update", "catch"],
    ["toggle-staleness", "Unable to update staleness", "catch"],
    ["toggle-auto-archive", "Unable to update auto-archive", "catch"],
    ["update-column-auto-assign", "Unable to update column auto-assign", "catch"],
    ["toggle-staleness-view", "Unable to update staleness for this view", "catch"],
    ["sort-board-by-staleness", "Unable to sort this board", "catch"],
    ["accept-task", "Unable to find this task on the board", "user"],
    ["accept-task", "No later column is available for this task", "user"],
    ["accept-task", "Unable to accept task", "catch"],
  ],
  "generalCommandActions.ts": [
    ["subscribe-google-calendar", "Could not generate your calendar feed URL", "catch"],
    ["copy-current-page-url", "Unable to copy current page URL", "user"],
    ["copy-branch-name", "Unable to copy branch name", "catch"],
    ["assign-task-to-me", "Unable to assign this task", "catch"],
    ["delete-all-chats", "Failed to delete all chat sessions", "response"],
    ["toggle-board-time-tracking", "Unable to update time tracking", "catch"],
    ["create-board", "Unable to create board", "catch"],
    ["create-column", "Error creating column", "catch"],
    ["create-column", "Error creating column", "response"],
  ],
  "commandDispatcher.ts": [
    ["manage-board", "Only board owner can manage this board", "user"],
    ["open-board-velocity-report", "Open a board first to see its velocity report", "user"],
    ["use-snippet", "Focus an editor before using a snippet", "user"],
  ],
  "commandDispatcherGroups.ts": [
    ["suggest-reply", "Open a task first to suggest a reply", "user"],
    ["start-kanban-tutorial", "Please navigate to a kanban board to start the tutorial", "user"],
    ["start-task-writer-tutorial", "Please navigate to a kanban board to start the tutorial", "user"],
  ],
};

function descendants(node, predicate) {
  const found = [];
  function visit(child) {
    if (predicate(child)) found.push(child);
    ts.forEachChild(child, visit);
  }
  visit(node);
  return found;
}

for (const [file, expected] of Object.entries(cases)) {
  test(`${file} routes every command error through notifyError without losing failures or reporting user guidance`, () => {
    const filename = `src/components/${file}`;
    const source = ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const bindings = handlerImport.importClause?.namedBindings;
    assert.ok(bindings && ts.isNamedImports(bindings));
    const binding = bindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");
    const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "error");
    assert.equal(rawErrors.length, 0, "no error path bypasses notifyError");
    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    assert.equal(calls.length, expected.length, "keeps every existing error popup");
    const actual = calls.map((call) => {
      assert.equal(call.arguments.length, 2);
      assert.ok(ts.isObjectLiteralExpression(call.arguments[1]));
      const options = Object.fromEntries(call.arguments[1].properties.map((property) => {
        assert.ok(ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer));
        return [property.name.text, property.initializer.text];
      }));
      assert.match(options.action, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      assert.ok(options.fallback, "keeps a plain fallback message");
      let enclosing = call.parent;
      while (enclosing && !ts.isCatchClause(enclosing)) enclosing = enclosing.parent;
      const error = call.arguments[0];
      if (enclosing) {
        assert.ok(enclosing.variableDeclaration && ts.isIdentifier(enclosing.variableDeclaration.name));
        assert.ok(ts.isIdentifier(error));
        assert.equal(error.text, enclosing.variableDeclaration.name.text, "passes the exact caught error, not a replacement");
        assert.deepEqual(options, { action: options.action, fallback: options.fallback }, "classifies caught failures using their original metadata");
        return [options.action, options.fallback, "catch"];
      }
      if (ts.isObjectLiteralExpression(error)) {
        assert.equal(file, "generalCommandActions.ts");
        assert.equal(error.properties.length, 1);
        assert.ok(ts.isShorthandPropertyAssignment(error.properties[0]));
        assert.equal(error.properties[0].name.text, "response", "preserves HTTP status and body for non-success responses");
        assert.deepEqual(options, { action: options.action, fallback: options.fallback }, "HTTP failures are not forced into the user bucket");
        return [options.action, options.fallback, "response"];
      }
      assert.ok(ts.isNewExpression(error) && ts.isIdentifier(error.expression));
      assert.equal(error.expression.text, "Error");
      assert.equal(error.arguments.length, 1);
      assert.ok(ts.isStringLiteral(error.arguments[0]));
      assert.equal(error.arguments[0].text, options.fallback, "keeps the existing user guidance");
      assert.deepEqual(options, { action: options.action, fallback: options.fallback, bucket: "user" }, "preconditions never fire bug telemetry or use handled-error quota");
      return [options.action, options.fallback, "user"];
    });
    assert.deepEqual(actual, expected, "preserves every action, fallback and error category");
  });
}
