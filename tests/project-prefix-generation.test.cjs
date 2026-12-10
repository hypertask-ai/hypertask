const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { getSequentialLetters } = loadModule("src/utils/helperFunctions/helperFunctions.ts");

function loadUpdateUniqueIdentifier(prisma) {
  const stubs = {
    "@/lib/planLimits": { assertBoardRoom: async () => {}, isPlanLimitReachedError: () => false },
    "@/lib/telemetry/activationOccurrences": { captureActivationOccurrence: async () => null, enqueueAgentTaskCompletion: async () => null },
    "@/lib/telemetry/savedWork": { enqueueBoardCreated: async () => "board-key", processAnalyticsIntentSoon: () => {}, enqueueTaskCreated: async () => "task-key", creationChannelFromHeader: () => 'web', CREATION_CHANNEL_HEADER: 'X-Hypertask-Creation-Channel', CREATION_AGENT_HEADER: 'X-Hypertask-Creation-Agent' },
    "@prisma/client": { LogType: {}, Status: {} },
    "../logs/createLog": { __esModule: true, default: () => {} },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/projectPrefix": { suggestProjectPrefix: title => getSequentialLetters(title) },
    "@/lib/flags": {},
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": {
      buildDefaultTitle: () => "",
    },
    "@/utils/helperFunctions/Views/FilterHelperFunctions": {
      defaultFilterSettings: {},
    },
    "./boardQuota": {
      FREE_BOARD_LIMIT_MESSAGE: "",
      isBoardLimitReached: async () => false,
    },
  };
  return loadModule("src/utils/controllers/projects/create.ts", stubs).updateUniqueIdentifier;
}

test("identical board titles always produce the same human-readable prefix", () => {
  const prefixes = Array.from({ length: 20 }, () =>
    getSequentialLetters("qa-2026-08-30-exploratory"),
  );

  assert.deepEqual(new Set(prefixes), new Set(["QAEX"]));
});

test("non-letter separators do not affect the deterministic prefix", () => {
  assert.equal(getSequentialLetters("qa-2026-08-30-ui"), "QAUI");
});

test("the last title word distinguishes boards with the same opening", () => {
  assert.equal(getSequentialLetters("Project Roadmap"), "PRRO");
  assert.equal(getSequentialLetters("Project Analytics"), "PRAN");
});

test("identically titled boards receive predictable collision suffixes", async () => {
  const identifiers = new Map();
  const prisma = {
    project: {
      findFirst: async ({ where }) => {
        const filter = where.OR[0].uniqueIdentifier;
        const clash = [...identifiers.values()].some(identifier =>
          filter.mode === "insensitive" ? identifier.toUpperCase() === filter.equals : identifier === filter,
        );
        return clash ? { id: 1 } : null;
      },
      update: async ({ where, data }) => {
        identifiers.set(where.id, data.uniqueIdentifier);
      },
    },
  };
  prisma.$transaction = async callback => callback({ ...prisma, $executeRaw: async () => {} });
  const updateUniqueIdentifier = loadUpdateUniqueIdentifier(prisma);

  for (let projectId = 101; projectId <= 112; projectId++) {
    await updateUniqueIdentifier(
      "team-1",
      "qa-2026-08-30-exploratory",
      projectId,
    );
  }

  assert.deepEqual([...identifiers.values()], [
    "QAEX",
    "QAEX1",
    "QAEX2",
    "QAEX3",
    "QAEX4",
    "QAEX5",
    "QAEX6",
    "QAEX7",
    "QAEX8",
    "QAEX9",
    "QAE10",
    "QAE11",
  ]);
});

test("automatic prefixes avoid legacy lowercase and mixed-case collisions", async () => {
  let assigned;
  const prisma = {
    project: {
      findFirst: async ({ where }) => {
        const filter = where.OR[0].uniqueIdentifier;
        const clash = ["qaex", "qAeX1"].some(identifier =>
          filter.mode === "insensitive" ? identifier.toUpperCase() === filter.equals : identifier === filter,
        );
        return clash ? { id: 1 } : null;
      },
      update: async ({ data }) => { assigned = data.uniqueIdentifier; },
    },
  };
  prisma.$transaction = async callback => callback({ ...prisma, $executeRaw: async () => {} });
  const updateUniqueIdentifier = loadUpdateUniqueIdentifier(prisma);
  assert.equal(await updateUniqueIdentifier("team-1", "qa-2026-08-30-exploratory", 101), "QAEX2");
  assert.equal(assigned, "QAEX2");
});
