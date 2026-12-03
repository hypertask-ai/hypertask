const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = {
  "src/components/Modals/RestApi/RestApiModal.tsx": 8,
  "src/components/Modals/Agent/AgentWebhookPanel.tsx": 7,
  "src/components/Modals/Agent/manage.modal.tsx": 6,
  "src/components/Modals/McpToken/hooks/useMcpConnections.ts": 6,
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

function optionsOf(call) {
  assert.ok(ts.isObjectLiteralExpression(call.arguments[1]));
  return Object.fromEntries(call.arguments[1].properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property));
    return [property.name.text, property.initializer];
  }));
}

function enclosingCatch(node) {
  let current = node.parent;
  while (current && !ts.isCatchClause(current) && !ts.isFunctionLike(current)) current = current.parent;
  return current && ts.isCatchClause(current) ? current : null;
}

function forwardsRealError(call, source) {
  const error = call.arguments[0];
  if (!ts.isIdentifier(error)) return false;
  return descendants(source, (node) => (ts.isParameter(node) || ts.isBindingElement(node))
    && ts.isIdentifier(node.name) && node.name.text === error.text).length > 0;
}

function isResponseStatus(node) {
  return ts.isPropertyAccessExpression(node) && node.name.text === "status" && ts.isIdentifier(node.expression)
    && ["response", "res"].includes(node.expression.text);
}

for (const [file, expected] of Object.entries(files)) {
  test(`${path.basename(file)} routes every error popup through notifyError`, () => {
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file, fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true, kind);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");
    const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "error");
    assert.equal(rawErrors.length, 0, "no error path bypasses notifyError");
    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    assert.equal(calls.length, expected, "every former popup is routed");
    for (const call of calls) {
      const options = optionsOf(call);
      assert.ok(options.action && ts.isStringLiteral(options.action) && /^[a-z]+(-[a-z]+)*$/.test(options.action.text), "kebab-case action");
      assert.ok(options.fallback && ts.isStringLiteral(options.fallback) && options.fallback.text, "plain fallback");
      const clause = enclosingCatch(call);
      if (clause) {
        assert.ok(ts.isIdentifier(call.arguments[0]));
        assert.equal(call.arguments[0].text, clause.variableDeclaration.name.text, "preserves the caught error");
        assert.deepEqual(Object.keys(options).sort(), ["action", "fallback"]);
      } else if (ts.isNewExpression(call.arguments[0])) {
        const userBucket = options.bucket && ts.isStringLiteral(options.bucket) && options.bucket.text === "user";
        assert.ok(userBucket || (options.status && isResponseStatus(options.status)), `${options.action.text} is a user error or carries the HTTP status`);
      } else {
        assert.ok(forwardsRealError(call, source), `${options.action.text} forwards the real failure`);
      }
    }
  });
}

test("thrown fetch failures carry the HTTP status so 4xx responses classify as user errors", () => {
  for (const file of ["src/components/Modals/Agent/AgentWebhookPanel.tsx", "src/components/Modals/Agent/manage.modal.tsx"]) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const throws = descendants(source, ts.isThrowStatement).filter((node) => descendants(node, (child) => ts.isIdentifier(child) && child.text === "Error").length > 0);
    assert.ok(throws.length > 0);
    for (const statement of throws) {
      const error = statement.expression;
      assert.ok(ts.isCallExpression(error) && ts.isPropertyAccessExpression(error.expression), `${file}: throw attaches metadata`);
      assert.equal(error.expression.expression.text, "Object");
      assert.equal(error.expression.name.text, "assign");
      assert.ok(ts.isObjectLiteralExpression(error.arguments[1]));
      const status = error.arguments[1].properties.find((property) => property.name.text === "status");
      assert.ok(status && ts.isPropertyAssignment(status) && isResponseStatus(status.initializer), `${file}: throw carries the HTTP status`);
    }
  }
});
