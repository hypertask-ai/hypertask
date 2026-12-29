const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const AGENT_ACCESS = "src/app/agents/[agentId]/useAgentBoardAccess.ts";
const CLI_AUTH = "src/app/cli-auth/page.tsx";

function source(relative) {
  const filename = path.join(root, relative);
  const kind = relative.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filename, fs.readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true, kind);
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

function imports(sourceFile, name, moduleSuffix) {
  return descendants(sourceFile, (node) => ts.isImportDeclaration(node)
    && node.importClause !== undefined
    && node.moduleSpecifier.text.endsWith(moduleSuffix)
    && descendants(node, (specifier) => ts.isImportSpecifier(specifier) && specifier.name.text === name).length > 0);
}

function strings(sourceFile) {
  return descendants(sourceFile, ts.isStringLiteral).map((node) => node.text);
}

function errorToasts(sourceFile) {
  return descendants(sourceFile, (node) => ts.isCallExpression(node)
    && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression)
    && node.expression.expression.text === "toast"
    && node.expression.name.text === "error");
}

test("agent archive and delete popups always go through notifyError", () => {
  const parsed = source(AGENT_ACCESS);
  assert.equal(imports(parsed, "notifyError", "@/lib/errors/userError").length, 1);
  assert.equal(errorToasts(parsed).length, 0, "no error popup bypasses the shared handler");
  const text = parsed.getFullText();
  assert.match(text, /notifyError\(error, \{ action, fallback \}\)/);
  assert.match(text, /reportAgentError\(e, "agent_access\.archive", "Could not archive agent"\)/);
  assert.match(text, /reportAgentError\(e, "agent_access\.delete", "Could not delete agent"\)/);

  const statusAssignments = descendants(parsed, (node) => ts.isPropertyAssignment(node)
    && node.name.text === "status");
  assert.ok(statusAssignments.some((node) => node.initializer.getText() === "res.status"), "delete error carries the HTTP status");
  const responseAssignment = descendants(parsed, (node) => ts.isPropertyAssignment(node)
    && node.name.text === "response");
  assert.equal(responseAssignment.length, 1, "delete error carries the response payload");
});

test("CLI auth copy and connect popups always go through notifyError", () => {
  const parsed = source(CLI_AUTH);
  assert.equal(imports(parsed, "notifyError", "@/lib/errors/userError").length, 1);
  assert.equal(errorToasts(parsed).length, 0, "no error popup bypasses the shared handler");
  const text = parsed.getFullText();
  assert.match(text, /action: "cli_auth\.copy"/);
  assert.match(text, /action: "cli_auth\.connect"/);
  assert.match(text, /bucket: "user"/);
  assert.match(text, /\}, \[port, reportConnectFailure\]\);/);

  const copyAction = descendants(parsed, (node) => ts.isCallExpression(node)
    && ts.isIdentifier(node.expression)
    && node.expression.text === "notifyError")
    .find((call) => call.getText().includes("cli_auth.copy"));
  assert.ok(copyAction, "the clipboard failure is routed through notifyError");
  assert.equal(copyAction.arguments[0].getText(), "undefined", "a clipboard refusal drops the raw browser error so the manual-copy fallback is shown");
  const copyOptions = copyAction.arguments[1];
  assert.ok(descendants(copyOptions, (node) => ts.isPropertyAssignment(node)
    && node.name.text === "bucket"
    && node.initializer.text === "user").length === 1, "a clipboard refusal is classified as the person's own action");

  assert.deepEqual(strings(parsed).filter((value) => value.includes("Copy failed")), [
    "Copy failed. Select the text in the field and copy manually (Ctrl/Cmd+C).",
  ]);
  assert.match(text, /reportCopyFailure\(\);/);
  assert.match(text, /reportConnectFailure\(err\);/);
});
