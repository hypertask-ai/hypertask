const { loadModule } = require("./loadModule.cjs");

function loadSharedRoute(getSessionUser = async () => null) {
  const stubs = { "@/lib/auth/session": require("./agent-board-scope.cjs").load("src/lib/auth/session.ts", {}), "@/lib/auth/getSessionUser": { getSessionUser }, "@/lib/auth/agentScope": require("./agent-board-scope.cjs").enforcedScope };
  return loadModule("src/lib/api/task-writes/route.ts", stubs);
}

function pagesHandler(routes, getSessionUser) {
  const { taskWriteHandler } = loadSharedRoute(getSessionUser);
  return taskWriteHandler(
    Object.fromEntries(Object.entries(routes).map(([method, route]) => [method, async () => route])),
  );
}

module.exports = { loadSharedRoute, pagesHandler };
