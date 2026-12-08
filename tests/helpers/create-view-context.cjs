const { withStubs } = require("./stub-map.cjs");
const { loadModule } = require("./loadModule.cjs");

function load(file, mocks) {
  mocks = withStubs({
    "@/lib/api/errorMessage": loadModule("src/lib/api/errorMessage.ts"),
    "./taskWriterSkills": loadModule("src/lib/ai/taskWriterSkills.ts"),
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/media/inlineAgentImages": loadModule("src/lib/media/inlineAgentImages.ts"),
    "@/lib/auth/agentScope": require("./agent-board-scope.cjs").enforcedScope,
  }, mocks);
  return loadModule(file, new Proxy({}, { has: (_, specifier) => specifier in mocks, get: (_, specifier) => ({ __esModule: true, ...mocks[specifier] }) }));
}

module.exports = { load };
