const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = [
  "src/components/PageComponents/TaskDetail/TaskInfoColumn/useTaskInfoLogic.ts",
  "src/components/PageComponents/TaskDetail/CommentAndDescription/UploadingDescription/index.tsx",
  "src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/DescriptionSubTasks/DescriptionPages.tsx",
  "src/components/Modals/commands/createBoard.tsx",
  "src/components/Modals/ViewModals/SaveViewModal.tsx",
  "src/components/Modals/TaskRelationPicker/TaskRelationPicker.tsx",
  "src/components/Modals/TaskDescriptionHistory/TaskDescriptionHistoryModal.tsx",
  "src/components/Modals/StartDate/index.tsx",
  "src/components/Modals/RemindMe/RemindMeComponent.tsx",
  "src/components/Modals/McpToken/hooks/useMcpToken.ts",
  "src/components/Modals/InteractiveTutorialMobileBlocking/InteractiveTutorialMobileBlocking.tsx",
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

function parse(filename) {
  const kind = filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, kind);
}

for (const filename of files) {
  test(`${filename} routes every error popup through notifyError`, () => {
    const source = parse(filename);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");

    const rawToasts = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast"
      && node.expression.name.text === "error");
    assert.equal(rawToasts.length, 0, "no raw toast.error popup bypasses notifyError");

    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    assert.equal(calls.length, 2, "both error popups use notifyError");

    for (const call of calls) {
      const [error, rawOptions] = call.arguments;
      assert.ok(error, "passes a caught or constructed error");
      assert.ok(rawOptions && ts.isObjectLiteralExpression(rawOptions), "passes an options object");
      const options = {};
      for (const property of rawOptions.properties) {
        assert.ok(ts.isPropertyAssignment(property), "notifyError options are plain assignments");
        if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) options[property.name.text] = property.initializer;
      }
      assert.ok(options.action && ts.isStringLiteral(options.action) && options.action.text.trim().length > 0, "names a non-empty action string");
      const fallback = options.fallback;
      assert.ok(fallback && (ts.isStringLiteral(fallback) || ts.isNoSubstitutionTemplateLiteral(fallback) || ts.isTemplateExpression(fallback)) && fallback.getText(source).length > 2, "keeps a plain fallback message");
    }
  });
}
