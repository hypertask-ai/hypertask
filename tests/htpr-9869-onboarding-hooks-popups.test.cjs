const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");

const files = {
  "src/components/RTE/Components/InlineDraftAiFloat.tsx": 1,
  "src/components/RTE/Components/inlineDraftAiActions.ts": 2,
  "src/components/PageComponents/Onboarding/Screens/CreateTeamOnboardingScreen.tsx": 3,
  "src/components/PageComponents/Onboarding/Screens/OnboardingScreen5.tsx": 2,
  "src/components/PageComponents/Onboarding/Screens/GenerateBoardOnboardingScreen.tsx": 2,
  "src/hooks/MultiPages/useAddDeleteTaskInBoards.tsx": 2,
  "src/hooks/MultiPages/HTC/useSignout.ts": 2,
  "src/hooks/MultiPages/AIChat/useAiChatPresentation.ts": 2,
  "src/hooks/MultiPages/AIChat/useAiChatAttachments.ts": 2,
  "src/components/useCommandsState.ts": 2,
  "src/components/notifications/ManageSplitsModal.tsx": 2,
};

function parse(filename) {
  const kind = filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filename, fs.readFileSync(path.join(root, filename), "utf8"), ts.ScriptTarget.Latest, true, kind);
}

function descendants(node, predicate) {
  const found = [];
  function visit(child) {
    if (predicate(child)) found.push(child);
    ts.forEachChild(child, visit);
  }
  if (node) visit(node);
  return found;
}

function propertiesOf(objectLiteral) {
  const found = {};
  for (const property of objectLiteral.properties) {
    if (ts.isPropertyAssignment(property)) found[property.name.text] = property.initializer;
    else if (ts.isShorthandPropertyAssignment(property)) found[property.name.text] = property.name;
  }
  return found;
}

function toastCalls(source, method) {
  return descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast"
    && node.expression.name.text === method);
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

function carriesHttpStatus(node) {
  return descendants(node, (child) => ts.isPropertyAssignment(child) && child.name.text === "status"
    && ts.isPropertyAccessExpression(child.initializer) && child.initializer.name.text === "status").length > 0;
}

for (const [filename, expected] of Object.entries(files)) {
  test(`${filename} routes every error popup through notifyError`, () => {
    const source = parse(filename);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    assert.ok(handlerImport.importClause.namedBindings.elements.some((node) => node.name.text === "notifyError"), "imports notifyError");
    assert.equal(toastCalls(source, "error").length, 0, "no error path bypasses notifyError");
    assert.equal(toastCalls(source, "promise").length, 0, "no promise toast bypasses notifyError");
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
      } else {
        const userGuidance = options.bucket && ts.isStringLiteral(options.bucket) && options.bucket.text === "user";
        const httpStatus = (options.status !== undefined && ts.isPropertyAccessExpression(options.status)) || carriesHttpStatus(call.arguments[0]);
        assert.ok(userGuidance || httpStatus, `${where} marks expected guidance as user or carries the HTTP status`);
      }
    }
  });
}

test("the inline draft AI panel stays inside its file-size ceiling", () => {
  const lines = fs.readFileSync(path.join(root, "src/components/RTE/Components/InlineDraftAiFloat.tsx"), "utf8").split("\n").length - 1;
  assert.ok(lines <= 1495, `${lines} lines exceeds the 1495 ceiling`);
});
