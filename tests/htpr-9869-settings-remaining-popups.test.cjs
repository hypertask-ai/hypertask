const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const files = {
  "src/components/Modals/Settings/PlansSection.tsx": {
    "start-checkout": "user",
    "open-checkout": "catch",
    "switch-to-free-plan": "catch",
  },
  "src/components/Modals/Settings/GitHubSection.tsx": {
    "select-repository": "user",
    "add-repositories": "user",
    "choose-repositories": "user",
  },
  "src/components/Modals/Settings/settingsNavigation.ts": {
    "open-github-settings": "user",
    "open-board-settings": "catch",
  },
  "src/components/Modals/Settings/SlackSection.tsx": {
    "disconnect-slack": "catch",
    "update-default-project": "catch",
  },
  "src/components/Modals/Settings/ManagementKeysSection.tsx": {
    "create-management-key": "catch",
    "revoke-management-key": "catch",
  },
  "src/components/Modals/Settings/BoardMemorySection.tsx": {
    "update-board-memory": "catch",
    "delete-board-memory": "catch",
  },
  "src/components/Modals/Settings/BoardLifecycleSettings.tsx": {
    "leave-board": "catch",
    "restore-board": "catch",
  },
  "src/components/Modals/Settings/AiModelsSection.tsx": {
    "update-ai-provider": "catch",
    "update-gdpr-safe-mode": "catch",
  },
  "src/components/Modals/Settings/AiFeaturesSection.tsx": {
    "update-ai-feature": "catch",
    "reset-ai-features": "catch",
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

function recoveryOf(call) {
  for (let node = call.parent; node; node = node.parent) {
    if (ts.isCatchClause(node)) return { kind: "catch", name: node.variableDeclaration?.name.text ?? null };
    if (ts.isTryStatement(node)) return { kind: null, name: null };
    if (ts.isFunctionLike(node)) {
      const owner = node.parent;
      const isPromiseCatch = owner && ts.isCallExpression(owner) && ts.isPropertyAccessExpression(owner.expression) && owner.expression.name.text === "catch";
      const isErrorHandler = owner && ts.isPropertyAssignment(owner) && owner.name.getText() === "onError";
      if (isPromiseCatch || isErrorHandler) return { kind: "callback", name: node.parameters[0]?.name.text ?? null };
      return { kind: null, name: null };
    }
  }
  return { kind: null, name: null };
}

function optionsOf(call) {
  assert.ok(ts.isObjectLiteralExpression(call.arguments[1]), "passes an options object");
  return Object.fromEntries(call.arguments[1].properties.map((property) => {
    assert.ok(ts.isPropertyAssignment(property));
    return [property.name.getText(), property.initializer];
  }));
}

const textOf = (node) => (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined);
const isKebabCase = (value) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value);

function isToastCall(node, method) {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "toast"
    && node.expression.name.text === method;
}

for (const [filename, expected] of Object.entries(files)) {
  test(`${filename} routes every remaining popup through notifyError`, () => {
    const source = ts.createSourceFile(
      filename,
      fs.readFileSync(path.resolve(__dirname, "..", filename), "utf8"),
      ts.ScriptTarget.Latest,
      true,
      filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    const handlerImport = source.statements.filter(ts.isImportDeclaration).find((node) => node.moduleSpecifier.text === "@/lib/errors/userError");
    assert.ok(handlerImport, "imports the shared error handler");
    const binding = handlerImport.importClause.namedBindings.elements.find((node) => (node.propertyName ?? node.name).text === "notifyError");
    assert.ok(binding, "imports notifyError");

    assert.equal(descendants(source, (node) => isToastCall(node, "error")).length, 0, "no error path bypasses notifyError");
    assert.equal(descendants(source, (node) => isToastCall(node, "promise")).length, 0, "no promise toast bypasses notifyError");

    const calls = descendants(source, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === binding.name.text);
    const seen = calls.map((call) => {
      const options = optionsOf(call);
      const action = textOf(options.action);
      assert.ok(action, "names the action");
      assert.ok(isKebabCase(action), `${action} is kebab-case`);
      assert.ok(action in expected, `${action} is an expected popup`);
      assert.ok(textOf(options.fallback), `${action} keeps its plain fallback`);

      const recovery = recoveryOf(call);
      if (expected[action] === "catch") {
        assert.ok(recovery.kind, `${action} runs inside a recovery block`);
        assert.ok(recovery.name, `${action} captures the real error`);
        assert.ok(ts.isIdentifier(call.arguments[0]), `${action} passes the caught error`);
        assert.equal(call.arguments[0].text, recovery.name, `${action} preserves the caught error`);
        assert.deepEqual(Object.keys(options).sort(), ["action", "fallback"], `${action} lets the failure classify itself`);
        return action;
      }

      assert.equal(recovery.kind, null, `${action} is not a caught failure`);
      assert.ok(textOf(options.bucket) === "user" || "status" in options || "response" in options, `${action} is tagged as an expected user error`);
      const error = call.arguments[0];
      assert.ok(ts.isNewExpression(error) && error.expression.text === "Error", `${action} builds its own Error`);
      assert.equal(textOf(error.arguments[0]), textOf(options.fallback), `${action} shows the message it reports`);
      return action;
    });

    assert.deepEqual(seen.sort(), Object.keys(expected).sort(), "every expected popup appears exactly once");
  });
}
