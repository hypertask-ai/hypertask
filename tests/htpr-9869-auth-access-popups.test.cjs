const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { definitions } = require("./helpers/flag-files.cjs");

const root = path.resolve(__dirname, "..");
const FLAG = "htpr-9869-auth-access-error-handler";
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

test("the auth and access popups flag ships to owners and QA as a small login-and-access risk", () => {
  const flag = definitions().find((definition) => definition.key === FLAG);
  assert.ok(flag, `${FLAG} definition is missing`);
  assert.equal(flag.kind, "bugfix");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
  assert.equal(flag.releaseRisk.risk, "small");
  assert.equal(flag.releaseRisk.highRisk, "access");
  assert.equal(flag.releaseRisk.harmEvidence.harm, "auth-bypass");
  assert.match(flag.description, /notifyError/);
  assert.match(flag.description, /toast\.error/);
});

test("agent archive and delete popups go through notifyError behind the flag", () => {
  const parsed = source(AGENT_ACCESS);
  assert.equal(imports(parsed, "notifyError", "@/lib/errors/userError").length, 1);
  assert.equal(imports(parsed, "HTPR_9869_AUTH_ACCESS_ERROR_HANDLER_FLAG", "@/lib/flags/keys").length, 1);
  const text = parsed.getFullText();
  assert.match(text, /useFlag\(HTPR_9869_AUTH_ACCESS_ERROR_HANDLER_FLAG\)/);
  assert.match(text, /notifyError\(error, \{ action, fallback \}\)/);
  assert.match(text, /reportAgentError\(e, "agent_access\.archive", "Could not archive agent"\)/);
  assert.match(text, /reportAgentError\(e, "agent_access\.delete", "Could not delete agent"\)/);

  const errorToasts = descendants(parsed, (node) => ts.isCallExpression(node)
    && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression)
    && node.expression.expression.text === "toast"
    && node.expression.name.text === "error");
  assert.equal(errorToasts.length, 1, "the legacy toast.error stays as the off switch in one place");

  const statusAssignments = descendants(parsed, (node) => ts.isPropertyAssignment(node)
    && node.name.text === "status");
  assert.ok(statusAssignments.some((node) => node.initializer.getText() === "res.status"), "delete error carries the HTTP status");
  const responseAssignment = descendants(parsed, (node) => ts.isPropertyAssignment(node)
    && node.name.text === "response");
  assert.equal(responseAssignment.length, 1, "delete error carries the response payload");
});

test("CLI auth copy and connect popups go through notifyError behind the flag", () => {
  const parsed = source(CLI_AUTH);
  assert.equal(imports(parsed, "notifyError", "@/lib/errors/userError").length, 1);
  assert.equal(imports(parsed, "HTPR_9869_AUTH_ACCESS_ERROR_HANDLER_FLAG", "@/lib/flags/keys").length, 1);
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
    "Copy failed. Select the text in the field and copy manually (Ctrl/Cmd+C).",
  ]);
  assert.match(text, /reportCopyFailure\(\);/);
  assert.match(text, /reportConnectFailure\(err\);/);
});
