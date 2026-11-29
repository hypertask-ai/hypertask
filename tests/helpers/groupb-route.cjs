const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..", "..");

function loadSharedRoute(getSessionUser = async () => null) {
  const javascript = ts.transpileModule(
    fs.readFileSync(path.join(root, "src/lib/api/task-writes/route.ts"), "utf8"),
    { compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
  ).outputText;
  const stubs = { "@/lib/auth/session": require("./agent-board-scope.cjs").load("src/lib/auth/session.ts", {}), "@/lib/auth/getSessionUser": { getSessionUser }, "@/lib/auth/agentScope": require("./agent-board-scope.cjs").enforcedScope };
  const mod = { exports: {} };
  new Function("require", "module", "exports", javascript)(
    (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      if (!specifier.startsWith(".") && !specifier.startsWith("@/") && !specifier.startsWith("src/") && !specifier.startsWith("scripts/") && !path.isAbsolute(specifier)) return require(specifier);
      throw new Error(`Missing module: ${specifier}`);
    },
    mod,
    mod.exports,
  );
  return mod.exports;
}

function pagesHandler(routes, getSessionUser) {
  const { taskWriteHandler } = loadSharedRoute(getSessionUser);
  return taskWriteHandler(
    Object.fromEntries(Object.entries(routes).map(([method, route]) => [method, async () => route])),
  );
}

module.exports = { loadSharedRoute, pagesHandler };
