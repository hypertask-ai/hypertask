const { withStubs } = require("./stub-map.cjs");
const path = require("node:path");
const { loadModule } = require("./loadModule.cjs");

const root = path.resolve(__dirname, "../..");

function load(file, mocks) {
  mocks = withStubs({ "@/lib/api/errorMessage": require("jiti")(__filename, { fsCache: false })(path.join(root, "src/lib/api/errorMessage.ts")), "./taskWriterSkills": require("jiti")(__filename, { fsCache: false })(path.join(root, "src/lib/ai/taskWriterSkills.ts")), "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html }, "@/lib/media/inlineAgentImages": require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: true })(path.join(root, "src/lib/media/inlineAgentImages.ts")), "@/lib/auth/agentScope": require("./agent-board-scope.cjs").enforcedScope }, mocks);
  return loadModule(file, new Proxy({}, {
    has: () => true,
    get: (_target, specifier) => specifier in mocks ? { __esModule: true, ...mocks[specifier] } : require(specifier),
  }));
}

module.exports = { load };
