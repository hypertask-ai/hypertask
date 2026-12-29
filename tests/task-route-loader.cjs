const { withStubs, straightBoardGuardStubs } = require("./helpers/stub-map.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");
const root = path.resolve(__dirname, "..");
const flagFiles = ["src/lib/flags/keys.ts", "src/lib/flags/definitions.ts", "src/lib/flags/definitions/index.generated.ts"];

function load(file, mocks = {}) {
  if (flagFiles.includes(file)) return require("./helpers/flag-files.cjs").load(file);
  const cache = new Map();
  const defaults = {
    ...straightBoardGuardStubs,
    "@/utils/controllers/tasks/attachAgentStatus": { attachAgentStatus: async (tasks) => tasks.map((task) => ({ ...task, agentStatus: null })) },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false, assertBoardRoom: async () => {}, assertTaskCountTransition: async () => {}, assertProjectTicketRoom: async () => {}, assertTicketRoom: async () => {} },
    "@/lib/storage/verifyTaskAttachmentLinks": { verifyTaskAttachmentLinks: async () => new Map() },
    get "@/lib/mcp/skills/context"() { return require("./helpers/mcp-skill-context.cjs"); },
    get "@/app/api/ai/_lib/aiFunding"() { return loadModule("src/app/api/ai/_lib/aiFunding.ts", stubs, { cache }); },
  };
  const stubs = new Proxy({}, {
    has: (_target, specifier) => specifier in mocks || Object.hasOwn(defaults, specifier),
    get: (_target, specifier) => specifier in mocks ? mocks[specifier] : defaults[specifier],
  });
  return loadModule(file, stubs, { cache });
}

function loadEndpoint(route, mocks = {}) {
  const appRoute = `src/app/api/${route}/route.ts`;
  if (!fs.existsSync(path.join(root, appRoute))) return load(`src/pages/api/${route}.ts`, mocks).default;
  const { taskWriteHandler } = load("src/lib/api/task-writes/route.ts", mocks);
  let handler;
  const routeModule = load(appRoute, { ...mocks, "@/lib/api/task-writes/appRoute": {
    appTaskWriteHandlers: (routes, options) => {
      const inner = taskWriteHandler(routes, options);
      handler = (req, res) => {
        for (const [name, value] of Object.entries(options?.responseHeaders ?? {})) res.setHeader(name, value);
        return inner(req, res);
      };
      return {};
    },
  } });
  return require("./helpers/app-route-pages.cjs").withNativeGet(handler, routeModule);
}

module.exports = { load, loadEndpoint, loadApiRoute: loadEndpoint, withStubs };
