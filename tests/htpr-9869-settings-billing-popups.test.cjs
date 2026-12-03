const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = {
  "src/components/Modals/Settings/ApiKeysSection.tsx": {
    "load-api-keys": ["catch", "Could not load API keys"],
    "save-api-key": ["catch", "Could not save API key"],
    "save-custom-endpoint": ["catch", "Could not save custom endpoint"],
    "update-api-key-always-use": ["catch", "Could not update API key"],
    "update-api-key-enabled": ["catch", "Could not update API key"],
    "remove-api-key": ["catch", "Could not remove API key"],
    "test-api-key": ["catch", "Could not test API key"],
  },
  "src/components/Modals/Settings/MembersSection.tsx": {
    "update-allowed-domains": ["catch", "Could not update domains"],
    "add-allowed-domain": ["user", null],
    "rename-team": ["catch", "Could not rename team"],
    "invite-member": ["user", "Open a board before inviting members"],
    "remove-team-member": ["catch", "Could not remove member"],
    "change-member-role": ["catch", "Could not change member role"],
  },
  "src/components/Modals/Settings/BillingSection.tsx": {
    "update-invoicing-email": ["catch", "Could not update invoicing email"],
    "open-billing-portal": ["user", "No billing account"],
    "open-billing-portal#catch": ["catch", "Could not open billing portal"],
    "open-checkout": ["user", "This team already has a plan. Use Manage billing."],
    "open-checkout#catch": ["catch", "Could not open checkout"],
    "cancel-subscription": ["catch", "Could not cancel subscription"],
  },
  "src/components/Modals/PurchasePlan/index.tsx": {
    "switch-account": ["user", "Could not switch accounts. Please sign in again."],
    "find-paywall-account": ["user", "Could not find your account. Please sign in again."],
    "create-paywall-team": ["catch", "Could not create your team. Please try again."],
    "manage-plan-as-member": ["user", null],
    "check-paywall-team": ["lookup", "Could not check your team. Please try again."],
    "prepare-checkout": ["catch", "Could not prepare checkout. Please try again."],
    "open-paywall-checkout": ["catch", "Could not open checkout. Please try again."],
  },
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

function caughtName(call) {
  for (let node = call.parent; node; node = node.parent) {
    if (ts.isCatchClause(node)) return node.variableDeclaration?.name.text ?? null;
    if (ts.isTryStatement(node)) return null;
    if (ts.isFunctionLike(node)) {
      const owner = node.parent;
      const isCatchCallback = owner && ts.isCallExpression(owner) && ts.isPropertyAccessExpression(owner.expression) && owner.expression.name.text === "catch";
      return isCatchCallback ? node.parameters[0].name.text : null;
    }
  }
  return null;
}

function optionsOf(call) {
  assert.ok(ts.isObjectLiteralExpression(call.arguments[1]), "passes an options object");
  return Object.fromEntries(call.arguments[1].properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property));
    return [property.name.text, property.initializer];
  }));
}

const textOf = (node) => (node && ts.isStringLiteral(node) ? node.text : undefined);

for (const [filename, cases] of Object.entries(files)) {
  test(`${filename} routes every error popup through notifyError`, () => {
    const source = ts.createSourceFile(filename, fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");
    const rawErrors = descendants(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast" && node.expression.name.text === "error");
    assert.equal(rawErrors.length, 0, "no error path bypasses notifyError");

    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    const seen = calls.map((call) => {
      const options = optionsOf(call);
      const action = textOf(options.action);
      assert.ok(action, "names the action");
      const caught = caughtName(call);
      const key = caught && `${action}#catch` in cases ? `${action}#catch` : action;
      assert.ok(key in cases, `${action} is an expected popup`);
      const [kind, fallback] = cases[key];
      if (kind === "catch") {
        assert.ok(caught, `${action} runs inside a catch`);
        assert.ok(ts.isIdentifier(call.arguments[0]) && call.arguments[0].text === caught, `${action} preserves the caught error`);
        assert.deepEqual(Object.keys(options).sort(), ["action", "fallback"]);
        assert.equal(textOf(options.fallback), fallback);
        return key;
      }
      assert.equal(caught, null, `${action} is not a caught failure`);
      if (kind === "lookup") {
        const error = call.arguments[0];
        assert.ok(ts.isBinaryExpression(error) && error.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken, "forwards the swallowed lookup error");
        assert.ok(ts.isPropertyAccessExpression(error.left) && error.left.name.text === "error");
        assert.ok(ts.isNewExpression(error.right) && error.right.expression.text === "Error");
        assert.equal(textOf(options.fallback), fallback);
        assert.equal(options.bucket, undefined, "lets the lookup failure classify itself");
        return key;
      }
      assert.ok(textOf(options.bucket) === "user" || "status" in options, `${action} is tagged as an expected user error`);
      const error = call.arguments[0];
      assert.ok(ts.isNewExpression(error) && error.expression.text === "Error", `${action} builds its own Error`);
      if (fallback === null) {
        assert.ok(ts.isIdentifier(options.fallback) || ts.isPropertyAccessExpression(options.fallback), `${action} reuses its dynamic message`);
        assert.equal(error.arguments[0].getText(), options.fallback.getText(), `${action} shows the same message it reports`);
      } else {
        assert.equal(textOf(options.fallback), fallback);
        assert.equal(textOf(error.arguments[0]), fallback);
      }
      return key;
    });
    assert.deepEqual(seen.sort(), Object.keys(cases).sort(), "every expected popup appears exactly once");
  });
}
