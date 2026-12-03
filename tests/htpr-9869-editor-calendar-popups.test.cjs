const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { loadModule } = require("./helpers/loadModule.cjs");

const { classifyUserError } = loadModule("src/lib/errors/userError.ts", {
  "react-hot-toast": { default: { error() {} } },
  "@/lib/telemetry/reportClientError": { reportClientError() {} },
});

const cases = {
  "src/hooks/General/useSnippetManager.ts": ["validate-snippet-title", "validate-snippet-content", "save-snippet", "delete-snippet"],
  "src/hooks/Calendar/useCalendarView.ts": ["save-calendar-views", "create-calendar-view", "rename-calendar-view", "delete-calendar-view"],
  "src/components/RTE/TiptapCreateTaskModal.tsx": ["wait-task-attachment-upload", "generate-task-title", "validate-task-title", "create-task", "create-task", "create-task"],
  "src/components/Modals/Settings/DeveloperAccessSection.tsx": ["create-api-key", "rotate-api-key", "revoke-api-key", "update-api-key-expiry"],
  "src/components/Modals/Settings/BoardGeneralSection.tsx": ["update-ticket-prefix", "update-board-notifications", "update-time-tracking", "update-column-auto-assign"],
  "src/components/Modals/CustomField/ManageCustomFieldsModal.tsx": ["rename-custom-field", "update-custom-field-visibility", "reorder-custom-fields", "delete-custom-field"],
  "src/app/page/[publicId]/PageEditor.tsx": ["save-page-conflict", "save-page-title", "save-page-content", "delete-page"],
};

function parse(file) {
  return ts.createSourceFile(file, fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function descendants(node, predicate) {
  const found = [];
  function visit(child) {
    if (predicate(child)) found.push(child);
    ts.forEachChild(child, visit);
  }
  visit(node);
  return found;
}

const isToastCall = (name) => (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
  && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === name;

function optionsOf(call) {
  assert.ok(ts.isObjectLiteralExpression(call.arguments[1]), "passes an options object");
  return Object.fromEntries(call.arguments[1].properties.map((property) => {
    if (ts.isShorthandPropertyAssignment(property)) return [property.name.text, property.name];
    assert.ok(ts.isPropertyAssignment(property), "options are plain assignments");
    return [property.name.text, property.initializer];
  }));
}

function caughtErrorName(call) {
  for (let node = call.parent; node; node = node.parent) {
    if (ts.isCatchClause(node)) return node.variableDeclaration?.name.text;
    if (ts.isFunctionLike(node)) {
      const host = node.parent;
      const isFailureCallback = (ts.isPropertyAssignment(host) && host.name.text === "onError")
        || (ts.isCallExpression(host) && ts.isPropertyAccessExpression(host.expression) && host.expression.name.text === "catch");
      return isFailureCallback ? node.parameters[0]?.name.text : undefined;
    }
  }
  return undefined;
}

function isBareError(node) {
  return ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Error";
}

for (const [file, actions] of Object.entries(cases)) {
  test(`${path.basename(file)} routes every error popup through notifyError`, () => {
    const source = parse(file);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => node.name.text === "notifyError");
    assert.ok(binding, "imports notifyError");
    assert.equal(descendants(source, isToastCall("error")).length, 0, "no raw toast.error");
    assert.equal(descendants(source, isToastCall("promise")).length, 0, "no toast.promise error bypass");

    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "notifyError");
    assert.deepEqual(calls.map((call) => optionsOf(call).action?.text), actions);
    for (const call of calls) {
      const options = optionsOf(call);
      assert.ok(ts.isStringLiteral(options.action), "action is a literal");
      assert.ok(ts.isStringLiteral(options.fallback) && options.fallback.text, "fallback is a plain message");
      const caught = caughtErrorName(call);
      if (caught) {
        assert.ok(ts.isIdentifier(call.arguments[0]), `${options.action.text} passes the real error`);
        assert.equal(call.arguments[0].text, caught, `${options.action.text} preserves the caught error`);
      } else {
        const userBucket = options.bucket && ts.isStringLiteral(options.bucket) && options.bucket.text === "user";
        assert.ok(userBucket || options.status, `${options.action.text} marks expected validation as a user error`);
      }
    }

    for (const clause of descendants(source, ts.isCatchClause)) {
      if (!descendants(clause.block, (node) => calls.includes(node)).length) continue;
      const throws = descendants(clause.parent.tryBlock, ts.isThrowStatement);
      for (const thrown of throws) assert.ok(!isBareError(thrown.expression), `throw at ${thrown.getText()} keeps HTTP status`);
    }
  });
}

test("Tiptap plan-limit refusals stay readable while other create failures report as bugs", () => {
  const source = parse("src/components/RTE/TiptapCreateTaskModal.tsx");
  const creates = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "notifyError"
    && optionsOf(node).action.text === "create-task");
  assert.equal(creates.length, 3);
  for (const call of creates) assert.equal(optionsOf(call).bucket.getText(), 'error instanceof PlanLimitRefusal ? "user" : undefined');
});

function evaluateThrow(node, scope) {
  const compiled = ts.transpileModule(`return (${node.getText()});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(scope), compiled)(...Object.values(scope));
}

test("fetch failures carry status so expected 4xx show the server message and 5xx report as bugs", () => {
  const developer = parse("src/components/Modals/Settings/DeveloperAccessSection.tsx");
  const helper = developer.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "requestFailure");
  assert.ok(helper, "developer access shares one failure builder");
  const compiled = ts.transpileModule(helper.getText(), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const requestFailure = new Function(`${compiled}; return requestFailure;`)();
  const page = parse("src/app/page/[publicId]/PageEditor.tsx");
  const pageThrows = descendants(page, ts.isThrowStatement).map((node) => node.expression);
  assert.equal(pageThrows.length, 2);
  const builders = [
    (status, data) => requestFailure({ status }, data, "Failed to create API key"),
    ...pageThrows.map((expression) => (status, data) => evaluateThrow(expression, { response: { status }, responseBody: data })),
  ];
  for (const build of builders) {
    const refused = classifyUserError(build(403, { error: "Not allowed here" }), { action: "fixture", fallback: "Fallback" });
    assert.deepEqual([refused.bucket, refused.userMessage, refused.status], ["user", "Not allowed here", 403]);
    const crashed = classifyUserError(build(500, { error: "stack detail" }), { action: "fixture", fallback: "Fallback" });
    assert.deepEqual([crashed.bucket, crashed.userMessage], ["bug", "Fallback"]);
  }
});
