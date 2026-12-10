const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

let searchArgs = null;

const stubs = {
  ai: { generateText: async () => assert.fail("not expected") },
  "node-html-parser": { parse: () => assert.fail("not expected") },
  "@/lib/prisma": { default: {} },
  "@/app/api/ai/_lib/aiUsage": { logAiUsage: async () => {} },
  "@/app/api/ai/_lib/byokKeys": {
    getByokOrTeamGatewayApiKeyForProvider: async () => undefined,
  },
  "@/app/api/ai/_lib/modelProvider": {
    aiUsageProviderForCredential: () => "gateway",
    gatewayProviderOptionsForModel: () => ({}),
    isAiGatewayEnabled: () => false,
    resolveAiModel: () => "model",
  },
  "@/utils/controllers/projects/getAllIncludes": {
    getProjectWhere: () => ({}),
  },
  "@/utils/controllers/turbopuffer/turbopufferHelper": {
    buildCustomInstructionFileRows: () => [],
    deleteCustomInstructionFileInTurbopuffer: async () => {},
    listCustomInstructionFileRows: async () => {
      throw new Error("temporary memory status failure");
    },
    searchCustomInstructionFiles: async (args) => {
      searchArgs = args;
      return [
        {
          content: "Use sentence case.",
          fileName: "Writing guide",
          fileType: "text/plain",
          source: "https://example.com/writing.txt",
        },
      ];
    },
    upsertCustomInstructionFileRowsToTurbopuffer: async () => {},
  },
};

const { retrieveCustomInstructionFileContext } = loadModule("src/app/api/ai/_lib/customInstructions.ts", stubs);

test("custom instructions remain available when memory status lookup fails", async () => {
  const context = await retrieveCustomInstructionFileContext({
    projectId: 15,
    prompt: "Draft a task",
  });

  assert.equal(searchArgs.includeBoardMemory, false);
  assert.equal(searchArgs.projectId, 15);
  assert.equal(
    context,
    "Custom instruction file: Writing guide\nSource: https://example.com/writing.txt\nContent: Use sentence case.",
  );
});
