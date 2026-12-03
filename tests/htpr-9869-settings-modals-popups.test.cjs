const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = {
  "src/components/RTE/Components/AudioButton.tsx": 5,
  "src/components/Modals/ViewModals/SmartSplitModal.tsx": 5,
  "src/components/Modals/Settings/WebhooksSection.tsx": 5,
  "src/components/Modals/Settings/BoardStalenessSection.tsx": 5,
  "src/components/Modals/Agent/agent.modal.tsx": 6,
  "src/components/Modals/ViewModals/ManageViewsModals.tsx": 4,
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

function propertiesOf(object) {
  return Object.fromEntries(object.properties.map((property) => {
    if (ts.isShorthandPropertyAssignment(property)) return [property.name.text, property.name];
    assert.ok(ts.isPropertyAssignment(property), "uses plain or shorthand assignments");
    return [property.name.text, property.initializer];
  }));
}

function optionsOf(call) {
  assert.ok(ts.isObjectLiteralExpression(call.arguments[1]), "passes an options object");
  return propertiesOf(call.arguments[1]);
}

function isPlainFallback(node) {
  if (ts.isStringLiteral(node)) return node.text.length > 0;
  return ts.isConditionalExpression(node) && ts.isStringLiteral(node.whenTrue) && ts.isStringLiteral(node.whenFalse);
}

function failureSource(call) {
  for (let node = call.parent; node; node = node.parent) {
    if (ts.isCatchClause(node)) return node.variableDeclaration.name.text;
    if (ts.isArrowFunction(node) && ts.isPropertyAssignment(node.parent) && node.parent.name.text === "onError") return node.parameters[0].name.text;
    if (ts.isFunctionLike(node)) return null;
  }
  return null;
}

function statusOf(node) {
  return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "response" && node.name.text === "status";
}

for (const [file, expected] of Object.entries(files)) {
  test(`${path.basename(file)} routes every error popup through notifyError`, () => {
    const source = ts.createSourceFile(file, fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");
    const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "error");
    assert.equal(rawErrors.length, 0, "no error popup bypasses notifyError");
    const promiseToasts = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "promise");
    assert.equal(promiseToasts.length, 0, "no toast.promise error message bypasses notifyError");
    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    assert.equal(calls.length, expected);
    for (const call of calls) {
      const options = optionsOf(call);
      assert.ok(options.action && ts.isStringLiteral(options.action) && /^[a-z]+(-[a-z]+)*$/.test(options.action.text), "names a kebab-case action");
      assert.ok(options.fallback && isPlainFallback(options.fallback), "keeps a plain fallback message");
      const caught = failureSource(call);
      if (caught) {
        assert.ok(ts.isIdentifier(call.arguments[0]) && call.arguments[0].text === caught, `${options.action.text} preserves the real failure`);
      } else {
        assert.ok(options.bucket && ts.isStringLiteral(options.bucket) && options.bucket.text === "user", `${options.action.text} marks expected validation as a user error`);
      }
    }
  });
}

test("dictation start failures from mic permission or device stay user errors", () => {
  const file = "src/components/RTE/Components/AudioButton.tsx";
  const source = ts.createSourceFile(file, fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const call = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "notifyError"
    && optionsOf(node).action?.text === "start-dictation")[0];
  assert.ok(call, "start-dictation popup uses notifyError");
  const bucket = optionsOf(call).bucket;
  assert.ok(bucket && ts.isStringLiteral(bucket) && bucket.text === "user");
});

for (const file of ["src/components/RTE/Components/AudioButton.tsx", "src/components/Modals/Settings/WebhooksSection.tsx"]) {
  test(`${path.basename(file)} HTTP failures carry status and response data so 4xx show the server message`, () => {
    const source = ts.createSourceFile(file, fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const failures = descendants(source, (node) => ts.isIfStatement(node) && node.expression.getText().startsWith("!response.ok"));
    assert.ok(failures.length > 0);
    for (const failure of failures) {
      const throws = descendants(failure.thenStatement, ts.isThrowStatement);
      assert.equal(throws.length, 1);
      const error = throws[0].expression;
      assert.ok(ts.isCallExpression(error) && error.expression.getText() === "Object.assign", "throws an Error with HTTP metadata");
      const metadata = propertiesOf(error.arguments[1]);
      assert.ok(statusOf(metadata.status), "keeps the HTTP status");
      assert.ok(ts.isObjectLiteralExpression(metadata.response));
      const response = propertiesOf(metadata.response);
      assert.ok(statusOf(response.status), "keeps the response status");
      assert.ok(ts.isIdentifier(response.data), "keeps the parsed response body");
    }
  });
}
