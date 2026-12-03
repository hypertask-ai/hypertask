const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = [
  "src/utils/api/global/apiHelpers/moveTaskHandler.ts",
  "src/hooks/Search/useSearch.ts",
  "src/hooks/MultiPages/useMoveTaskToSection.ts",
  "src/hooks/MultiPages/Tasks/useCreateTaskModalStates.ts",
  "src/hooks/MultiPages/HTC/useHTCTaskAndComments.ts",
  "src/hooks/MultiPages/AIChat/useChatShortcuts.tsx",
  "src/hooks/Inbox/useInboxZeroActions.ts",
  "src/hooks/Homepage/useKanbanModalStates.ts",
  "src/hooks/Homepage/useHandleKeyDownOperations.ts",
  "src/hooks/Homepage/Views/useKanbanViews.ts",
  "src/hooks/General/useUndo.tsx",
  "src/hooks/General/tutorialSteps.ts",
  "src/hooks/Calendar/useCalendarDragDrop.ts",
  "src/components/sidebars/RightSidebar/UserPreference.tsx",
  "src/components/notifications/inboxSplit/index.tsx",
  "src/components/notifications/InboxDraftRow.tsx",
  "src/components/commandModalPanels2.tsx",
  "src/components/RTE/useTaskDetailEditorSave.tsx",
  "src/components/RTE/Components/MobileCommentImproveButton.tsx",
  "src/components/PageComponents/TaskDetail/TopRow/TaskTitle.tsx",
  "src/components/PageComponents/TaskDetail/TaskInfoColumn/TaskTime.tsx",
];

function parse(filename) {
  const kind = filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, kind);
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

function optionsOf(call) {
  const rawOptions = call.arguments[1];
  assert.ok(rawOptions && ts.isObjectLiteralExpression(rawOptions), "passes an options object");
  return Object.fromEntries(rawOptions.properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property), "notifyError options are plain assignments");
    return [property.name.text, property.initializer];
  }));
}

function caughtName(call) {
  for (let node = call.parent; node; node = node.parent) {
    if (ts.isCatchClause(node)) return node.variableDeclaration?.name.text ?? null;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {
      const owner = node.parent;
      const catchCallback = ts.isCallExpression(owner) && ts.isPropertyAccessExpression(owner.expression) && owner.expression.name.text === "catch";
      return catchCallback ? node.parameters[0]?.name.text ?? null : undefined;
    }
  }
  return undefined;
}

for (const filename of files) {
  test(`${filename} routes its error popup through notifyError`, () => {
    const source = parse(filename);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => node.name.text === "notifyError");
    assert.ok(binding, "imports notifyError");

    const rawToasts = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast"
      && node.expression.name.text === "error");
    assert.equal(rawToasts.length, 0, "no raw toast.error bypasses notifyError");

    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "notifyError");
    assert.ok(calls.length >= 1, "keeps a notifyError call");

    for (const call of calls) {
      const error = call.arguments[0];
      const options = optionsOf(call);
      assert.ok(options.action && ts.isStringLiteral(options.action) && options.action.text.trim().length > 0, "names a non-empty action");
      assert.ok(options.action.text === options.action.text.trim(), "action has no surrounding whitespace");
      assert.ok(options.fallback, "keeps a plain fallback message");
      assert.ok(!ts.isStringLiteral(options.fallback) || options.fallback.text.trim().length > 0, "fallback is not empty");
      const caught = caughtName(call);
      if (caught) {
        assert.ok(ts.isIdentifier(error), `${options.action.text} passes the caught error`);
        assert.equal(error.text, caught, `${options.action.text} preserves the caught error`);
      }
    }
  });
}
