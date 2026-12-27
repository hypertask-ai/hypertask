const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = {
  "src/app/time/TimeComp.tsx": {
    catches: {
      "stop-timer": "Unable to stop timer",
      "pause-timer": "Unable to pause timer",
      "resume-timer": "Unable to resume timer",
      "add-time-entry": "Unable to add time entry",
      "bulk-delete-time-entries": "Unable to delete time entries",
    },
    validations: 4,
  },
  "src/app/time/TimeEntryRowContent.tsx": {
    catches: {
      "edit-time-entry": "Unable to edit time entry",
      "delete-time-entry": "Unable to delete time entry",
    },
    validations: 2,
  },
  "src/components/Modals/TimeLog/TimeLogModal.tsx": {
    catches: {
      "add-time-entry": "Unable to add time entry",
      "delete-time-entry": "Unable to delete time entry",
      "edit-time-entry": "Unable to edit time entry",
    },
    validations: 4,
  },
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

function parse(filename) {
  return ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function enclosingCatch(node) {
  let current = node.parent;
  while (current && !ts.isCatchClause(current)) current = current.parent;
  return current;
}

function optionsOf(call) {
  assert.ok(ts.isObjectLiteralExpression(call.arguments[1]));
  return Object.fromEntries(call.arguments[1].properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property));
    return [property.name.text, property.initializer];
  }));
}

function notifyCalls(filename) {
  const source = parse(filename);
  const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
  assert.ok(handlerImport, "imports the shared error handler");
  const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
  assert.ok(binding, "imports notifyError");
  const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "error");
  assert.equal(rawErrors.length, 0, "no error popup bypasses notifyError");
  return descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
}

for (const [filename, expected] of Object.entries(files)) {
  test(`${filename} routes every caught time tracking failure through notifyError with the real error`, () => {
    const caught = notifyCalls(filename).filter((call) => enclosingCatch(call));
    const seen = {};
    for (const call of caught) {
      const clause = enclosingCatch(call);
      assert.ok(clause.variableDeclaration, "the catch captures the error");
      assert.ok(ts.isIdentifier(call.arguments[0]));
      assert.equal(call.arguments[0].text, clause.variableDeclaration.name.text, "passes the caught error, not a synthetic one");
      const options = optionsOf(call);
      assert.deepEqual(Object.keys(options).sort(), ["action", "fallback"]);
      assert.ok(ts.isStringLiteral(options.action) && ts.isStringLiteral(options.fallback));
      seen[options.action.text] = options.fallback.text;
    }
    assert.equal(caught.length, Object.keys(expected.catches).length);
    assert.deepEqual(seen, expected.catches);
  });

  test(`${filename} marks form validation popups as user errors so they never report as bugs`, () => {
    const validations = notifyCalls(filename).filter((call) => !enclosingCatch(call) && ts.isNewExpression(call.arguments[0])
      && ts.isStringLiteral(call.arguments[0].arguments[0]));
    assert.equal(validations.length, expected.validations);
    for (const call of validations) {
      const options = optionsOf(call);
      assert.ok(ts.isStringLiteral(options.bucket));
      assert.equal(options.bucket.text, "user");
      assert.ok(ts.isStringLiteral(options.action) && options.action.text.startsWith("validate-"));
      assert.equal(options.fallback.text, call.arguments[0].arguments[0].text, "shows the validation message");
    }
  });
}

test("the time report passes the query failure itself and reports an all-failed bulk delete", () => {
  const filename = "src/app/time/TimeComp.tsx";
  const others = notifyCalls(filename).filter((call) => !enclosingCatch(call) && !(ts.isNewExpression(call.arguments[0])
    && ts.isStringLiteral(call.arguments[0].arguments[0])));
  assert.equal(others.length, 2);
  const [load, bulk] = others;
  assert.ok(ts.isPropertyAccessExpression(load.arguments[0]));
  assert.equal(load.arguments[0].getText(), "report.error", "keeps the HTTP status attached by requestJson");
  const loadOptions = optionsOf(load);
  assert.equal(loadOptions.action.text, "load-time-entries");
  assert.equal(loadOptions.fallback.text, "Unable to load time entries");
  assert.equal(loadOptions.bucket, undefined, "status decides whether a load failure is a bug");
  const bulkOptions = optionsOf(bulk);
  assert.equal(bulkOptions.action.text, "bulk-delete-time-entries");
  assert.ok(ts.isNewExpression(bulk.arguments[0]) && ts.isIdentifier(bulk.arguments[0].arguments[0]));
  assert.equal(bulkOptions.fallback.getText(), bulk.arguments[0].arguments[0].text, "shows the deleted and failed counts");
});
