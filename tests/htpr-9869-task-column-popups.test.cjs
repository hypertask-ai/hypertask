const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = [
  ["src/hooks/General/useCopyURL.ts", 12],
  ["src/hooks/Task Detail/CommentAndDescriptionHooks/useSaveContent.ts", 10],
  ["src/components/Modals/commands/manageColumn.tsx", 9],
];
const clipboardFile = "src/hooks/General/useCopyURL.ts";
const reportedInternalFailures = new Set(["prepare-description"]);

function descendants(node, predicate) {
  const found = [];
  function visit(child) {
    if (predicate(child)) found.push(child);
    ts.forEachChild(child, visit);
  }
  visit(node);
  return found;
}

function enclosingCatch(node) {
  for (let parent = node.parent; parent && !ts.isFunctionLike(parent); parent = parent.parent) {
    if (ts.isCatchClause(parent)) return parent;
  }
  return null;
}

function optionsOf(call) {
  const literal = call.arguments[1];
  assert.ok(literal && ts.isObjectLiteralExpression(literal), "passes an options object");
  return Object.fromEntries(literal.properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property), "options are plain assignments");
    return [property.name.text, property.initializer];
  }));
}

for (const [filename, expectedCalls] of files) {
  test(`${filename} routes every error popup through notifyError with real errors and user buckets`, () => {
    const source = ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, filename.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");
    const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "error");
    assert.equal(rawErrors.length, 0, "no error popup bypasses notifyError");
    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    assert.equal(calls.length, expectedCalls, "every former popup is routed");
    for (const call of calls) {
      const options = optionsOf(call);
      assert.ok(options.action && ts.isStringLiteral(options.action) && /^[a-z]+(-[a-z]+)*$/.test(options.action.text), "names a kebab-case action");
      assert.ok(options.fallback, `${options.action.text} keeps a fallback message`);
      const bucket = options.bucket && ts.isStringLiteral(options.bucket) ? options.bucket.text : null;
      if (filename === clipboardFile) assert.equal(bucket, "user", `${options.action.text} clipboard failures never report as bugs`);
      const caught = enclosingCatch(call);
      if (caught) {
        assert.ok(ts.isIdentifier(call.arguments[0]), `${options.action.text} passes the caught error`);
        assert.equal(call.arguments[0].text, caught.variableDeclaration.name.text, `${options.action.text} preserves the caught error`);
      } else if (!reportedInternalFailures.has(options.action.text)) {
        assert.ok(bucket === "user" || options.status, `${options.action.text} marks expected validation as user or passes the HTTP status`);
      }
    }
  });
}
