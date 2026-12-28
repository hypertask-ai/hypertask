const { withStubs, quietPersonalLogStub, straightBoardGuardStubs } = require("./helpers/stub-map.cjs");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const compiledSourceCache = new Map();
const plainLanguageTicketStubs = require("./helpers/plain-language-ticket-stubs.cjs");
const blockingStubs = require("./helpers/mcp-task-list-blocking-stubs.cjs");

function load(file, mocks = {}) {
  const cache = new Map();
  function requireSource(specifier, directory) {
    if (specifier in mocks) {
      let mock = mocks[specifier];
      if (specifier === "@/utils/controllers/projects/getAllIncludes" && !mock.blockedByRelationsInclude) {
        mock = { blockedByRelationsInclude: blockingStubs.blockedByRelationsIncludeStub, ...mock };
      }
      return Object.hasOwn(mock, "default") ? { __esModule: true, ...mock } : mock;
    }
    if (specifier in require("./helpers/stub-map.cjs").waitingActivityStubs) return require("./helpers/stub-map.cjs").waitingActivityStubs[specifier];
    if (specifier === "@/utils/controllers/tasks/attachOpenBlockingTasks" && !(specifier in mocks)) {
      return blockingStubs.attachOpenBlockingTasksStub;
    }
    if (specifier === "@/utils/controllers/tasks/attachAgentStatus" && !(specifier in mocks)) {
      return { attachAgentStatus: async (tasks) => tasks.map((task) => ({ ...task, agentStatus: null })) };
    }
    if (specifier === "@/lib/blockingTasks" && !file.endsWith("blockingTasks.ts") && !(specifier in mocks)) {
      return blockingStubs.blockingTasksMapperStub;
    }
    if (specifier in plainLanguageTicketStubs) return plainLanguageTicketStubs[specifier];
    if (specifier === "@/utils/controllers/logs/quietPersonalLog") return quietPersonalLogStub();
    if (specifier in straightBoardGuardStubs) return straightBoardGuardStubs[specifier];
    if (specifier === "@/lib/mcp/skills/context") return require("./helpers/mcp-skill-context.cjs");
    if (specifier === "@/lib/planLimits") return { isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false, assertBoardRoom: async () => {}, assertTaskCountTransition: async () => {}, assertProjectTicketRoom: async () => {}, assertTicketRoom: async () => {} };
    if (specifier === "@/lib/storage/verifyTaskAttachmentLinks") return { verifyTaskAttachmentLinks: async () => new Map() };
    if (specifier === "@/utils/controllers/tasks/userCommentCounts") return { userCommentCountsByTaskId: async () => new Map() };
    if (specifier === "@/lib/savedViews/boardDefaultSubtasks") return { boardDefaultShowsSubtasks: async () => false };
    if (!specifier.startsWith("@/") && !specifier.startsWith(".") && !path.isAbsolute(specifier)) return require(specifier);
    const base = specifier.startsWith("@/")
      ? path.join(root, "src", specifier.slice(2))
      : path.resolve(directory, specifier);
    if ([base, `${base}.ts`].includes(path.join(root, "src/lib/flags/definitions/index.generated.ts"))) return require("./helpers/flag-files.cjs").load("src/lib/flags/definitions/index.generated.ts");
    const filename = [base, `${base}.ts`, `${base}.cjs`, `${base}.mjs`].find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    if (filename === path.join(root, "src/lib/flags/keys.ts")) return require("./helpers/flag-files.cjs").load("src/lib/flags/keys.ts");
    if (filename === path.join(root, "src/lib/flags/definitions.ts")) return require("./helpers/flag-files.cjs").load("src/lib/flags/definitions.ts");
    if (!filename) throw new Error(`Missing module: ${specifier}`);
    if (cache.has(filename)) return cache.get(filename).exports;
    if (filename.endsWith(".json")) return JSON.parse(fs.readFileSync(filename, "utf8"));
    const loadedModule = { exports: {} };
    cache.set(filename, loadedModule);
    const sourceStamp = `${fs.statSync(filename).mtimeMs}:${fs.statSync(filename).size}`;
    let compiled = compiledSourceCache.get(filename)?.code;
    if (compiledSourceCache.get(filename)?.stamp !== sourceStamp) {
      compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
        fileName: filename.endsWith(".mjs") ? filename.replace(/\.mjs$/, ".ts") : filename,
      }).outputText;
      compiledSourceCache.set(filename, { stamp: sourceStamp, code: compiled });
    }
    new Function("require", "module", "exports", compiled)(
      (next) => requireSource(next, path.dirname(filename)), loadedModule, loadedModule.exports,
    );
    return loadedModule.exports;
  }
  return requireSource(path.join(root, file), root);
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
