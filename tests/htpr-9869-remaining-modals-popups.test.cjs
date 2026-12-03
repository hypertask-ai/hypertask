const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = [
  "src/components/PageComponents/TaskDetail/CommentAndDescription/AgentRunActivityRow.tsx",
  "src/components/PageComponents/TaskDetail/AI Task Writer/AITaskWriterContainer.tsx",
  "src/components/Modals/commands/moveToColumn.tsx",
  "src/components/Modals/SwipeUnread/SwipeUnread.tsx",
  "src/components/Modals/Settings/TeamAgentsSection.tsx",
  "src/components/Modals/Settings/McpTokenControls.tsx",
  "src/components/Modals/Settings/BoardTaskTemplatesSection.tsx",
  "src/components/Modals/Settings/BoardPlanningSection.tsx",
  "src/components/Modals/Settings/AddExistingAgentPicker.tsx",
  "src/components/Modals/MobileBlockingOverlay/MobileBlockingOverlay.tsx",
  "src/components/Modals/McpToken/components/ConnectInstructions.tsx",
  "src/components/Modals/CreateTaskGloballyModal/CreateTaskModalBody.tsx",
  "src/components/Modals/Calendar/views.modal.tsx",
  "src/components/Modals/BlockedByPerson/BlockedByPerson.tsx",
  "src/components/Modals/Agent/disabled.modal.tsx",
  "src/components/Modals/AICustomPrompt/FileUploader.tsx",
  "src/components/Modals/AICustomPrompt/AiCustomInstructionsFileContainer.tsx",
  "src/components/Modals/AICustomPrompt/ActionRow.tsx",
  "src/components/Common/AttachmentsUpload/useAttachmentUploadState.ts",
  "src/components/Common/AttachmentsUpload/SingleFileInputPreview.tsx",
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

function notifyBinding(source) {
  const declaration = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
  const bindings = declaration?.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return undefined;
  return bindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
}

function actionOf(call, source) {
  const options = call.arguments[1];
  if (!options || !ts.isObjectLiteralExpression(options)) return undefined;
  const property = options.properties.find((node) => ts.isPropertyAssignment(node) && node.name.getText(source) === "action");
  const value = property?.initializer;
  if (!value || !(ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))) return undefined;
  return value.text.trim() || undefined;
}

test("remaining modal, settings and upload popups route through notifyError", () => {
  const problems = [];
  for (const filename of files) {
    const source = parse(filename);
    const binding = notifyBinding(source);
    if (!binding) {
      problems.push(`${filename}: does not import notifyError`);
      continue;
    }

    const rawToasts = descendants(source, (node) => ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast"
      && node.expression.name.text === "error");
    if (rawToasts.length > 0) problems.push(`${filename}: keeps ${rawToasts.length} raw toast.error popup(s)`);

    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    if (calls.length === 0) problems.push(`${filename}: has no notifyError popup`);
    for (const call of calls) {
      if (!actionOf(call, source)) problems.push(`${filename}: notifyError call without a non-empty action string`);
    }
  }
  assert.deepEqual(problems, []);
});
