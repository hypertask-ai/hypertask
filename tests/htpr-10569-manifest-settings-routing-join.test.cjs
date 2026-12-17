const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function gate(expected) {
  let count = 0, release;
  const ready = new Promise((resolve) => { release = resolve; });
  return async () => { if (++count >= expected) release(); await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error("calls ran sequentially")), 200))]); };
}

function manifestStubs(overrides = {}) {
  return {
    "@/lib/api/refusalError": { ServerError: class extends Error {} },
    "@prisma/client": { LogType: { Board: "Board" }, Status: { Normal: "Normal", Deleted: "Deleted" } },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 1 } },
    "@/utils/generateRank": { __esModule: true, default: () => "rank" },
    "@/lib/planLimits": { assertBoardRoom: async () => undefined, isPlanLimitsEnabled: async () => false },
    "@/lib/constants/constants": { PriorityConstants: [], EstimateConstants: [] },
    "@/lib/mcp/webhooks/taskEvents": { persistTaskCreatedWebhook: async () => [] },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => undefined },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskCreatedPending: async () => undefined },
    "@/lib/api/task-writes/create-global-effects": { schedulePostCreateWork: () => undefined, createPriorityActivity: async () => undefined },
    "@vercel/functions": { waitUntil: () => {} },
    "@/utils/controllers/logs/createLog": { __esModule: true, default: () => undefined },
    "@/models/model": {},
    "@/utils/controllers/activities/createEstimateActivity": { __esModule: true, default: async () => undefined },
    "@/lib/telemetry/savedWork": { enqueueBoardCreated: async () => "board-key", processAnalyticsIntentSoon: () => undefined, enqueueTaskCreated: async () => "task-key" },
    "@/lib/mcp/tasks/services": { createTask: async () => undefined },
    "./links": { buildMcpBoardUrl: (id) => `board/${id}`, buildMcpTaskUrl: (projectId, index) => `task/${projectId}/${index}` },
    ...overrides,
  };
}

const manifest = { title: "Board", description: "", labels: [], sections: [{ title: "Todo" }, { title: "Done" }], tasks: [{ title: "A", sectionIndex: 0, labelNames: [], priority: 0, estimate: 0, description: "" }] };
const params = { teamId: "team-1", googleAccountId: "google-1", manifest, userId: 6, userEmail: "u@example.test", creation: { method: "api", channel: "web", agentId: null } };
const sectionRows = [{ id: 101, section_title: "Todo", ranking: "a" }, { id: 102, section_title: "Done", ranking: "b" }];

test("createBoardFromManifest joins reads, overlaps setup and reads, and counts sections from created tasks", async () => {
  const setupGate = gate(2);
  const readGate = gate(2);
  const projectQueries = [];
  let projectReads = 0;
  let taskCount = 0;
  const project = { id: 15, title: "Board", createdAt: new Date(0), owner: { displayName: "Owner" }, team: { title: "Team" } };
  const prisma = {
    project: {
      findUniqueOrThrow: async (query) => { projectQueries.push(query); if (++projectReads === 1) return project; await readGate(); return { id: 15, title: "Board", name: "project-15", uniqueIdentifier: "TST", teamId: "team-1" }; },
      updateMany: async () => undefined, update: async () => undefined,
    },
    section: { findMany: async () => { await readGate(); return sectionRows; } },
    task: { count: async () => { throw new Error("task.count must not be called"); }, updateMany: async () => undefined },
  };
  const stubs = manifestStubs({
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/utils/controllers/projects/createProjectWithStableName": { createProjectWithStableName: async () => ({ id: 15 }) },
    "@/utils/controllers/projects/create": {
      createProjectViewAndCreateDefault: async () => { await setupGate(); },
      updateUniqueIdentifier: async () => { await setupGate(); return "TST"; },
    },
    "@/lib/mcp/tasks/services": { createTask: async (args) => { taskCount += 1; return { id: 40 + taskCount, projectId: args.projectId, title: args.title, uniqueIndex: taskCount, ticketNumber: `TST-${taskCount}` }; } },
  });
  const { createBoardFromManifest } = loadModule("src/lib/mcp/boards/createBoardFromManifest.ts", stubs);
  const result = await createBoardFromManifest(params);
  assert.equal(projectQueries[0].relationLoadStrategy, "join");
  assert.deepEqual(result.sections.map((section) => section.taskCount), [1, 0]);
});

test("createBoardFromManifest joins the created task read in the atomic plan-limits path", async () => {
  const taskCreateQueries = [];
  const tx = {
    section: { findMany: async () => sectionRows },
    label: { create: async (args) => ({ id: "label-1", ...args.data }) },
    task: { create: async (query) => { taskCreateQueries.push(query); return { id: 50, ticketNumber: "TST-1", projectId: 15, title: "A", sectionId: 101, priority: null, estimate: null, dueDate: null, startDate: null, section: "Todo" }; } },
    project: { update: async () => undefined },
  };
  const prisma = { $transaction: async (callback) => callback(tx), team: { findUnique: async () => ({ title: "Team" }) } };
  const stubs = manifestStubs({
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/planLimits": { assertBoardRoom: async () => undefined, isPlanLimitsEnabled: async () => true },
    "@/utils/controllers/projects/createProjectWithStableName": { createProjectWithStableName: async () => ({ id: 15, title: "Board", name: "project-15", createdAt: new Date(0) }) },
    "@/utils/controllers/projects/create": { createProjectViewAndCreateDefault: async () => undefined, updateUniqueIdentifier: async () => "TST" },
  });
  const { createBoardFromManifest } = loadModule("src/lib/mcp/boards/createBoardFromManifest.ts", stubs);
  const result = await createBoardFromManifest(params);
  assert.equal(result.board.id, 15);
  assert.equal(taskCreateQueries.length, 1);
  assert.equal(taskCreateQueries[0].relationLoadStrategy, "join");
});

test("teamAreas joins project reads for board and view context", async () => {
  const projectQueries = [];
  const prisma = {
    project: { findFirst: async (query) => { projectQueries.push(query); if (query.select?.team) return { id: 15, team: { id: "team-1", aiProviderSettings: null, googleAccount: { userId: 6 } } }; return { project_view: null }; } },
    section: { findMany: async () => [] },
  };
  const { readTeamAreaPage } = loadModule("src/lib/ai/settings/teamAreas.ts", {
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" }, Prisma: {} },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/flags": stubFlags({ "htpr-9282-team-settings-chat": true }),
    "@/lib/flags/definitions/htpr-9282-team-settings-chat": { HTPR_9282_TEAM_SETTINGS_CHAT_FLAG: "htpr-9282-team-settings-chat" },
    "@/lib/aiProviders": { AI_PROVIDERS: [], getAiProviderByByokKey: () => null, isAiProviderKey: () => false, isByokProviderKey: () => false, isByokProviderRestrictedInGdprSafeMode: () => false, isGdprSafeModeEnabled: () => false, resolveTeamProviderEnabled: () => false },
    "@/utils/controllers/section/viewColumnVisibility": { applyColumnVisibility: () => [], isColumnVisibleInView: () => true },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { withLockedTeamAiSettings: async () => undefined },
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/lib/ai/customEndpoint": { parseCustomEndpointConfig: () => null },
  });
  const result = await readTeamAreaPage(6, { section: "board-general", projectId: 15 });
  assert.deepEqual(result, { columns: [] });
  assert.equal(projectQueries.length, 2);
  for (const query of projectQueries) assert.equal(query.relationLoadStrategy, "join");
});

test("handleGithubLifecycleWebhook overlaps repository rename pull request updates and counts successes", async () => {
  const updateGate = gate(2);
  const updated = [];
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  const prisma = {
    boardGithubRepository: { updateMany: async () => ({ count: 1 }) },
    taskPullRequest: { findMany: async () => [{ id: 1, number: 11 }, { id: 2, number: 22 }], update: async (query) => { await updateGate(); if (query.where.id === 2) throw new Error("update failed"); updated.push(query.where.id); } },
  };
  try {
    const { handleGithubLifecycleWebhook } = loadModule("src/lib/github/boardRepositoryRouting.ts", {
      "@/lib/prisma": { __esModule: true, default: prisma },
      "./boardConnections": { githubRepositoryId: (value) => String(value), resolveBoardGithubRepository: () => null },
    });
    const result = await handleGithubLifecycleWebhook("repository", { action: "renamed", repository: { id: 123, full_name: "owner/renamed", fork: false } });
    assert.equal(result.body.updatedPullRequests, 1);
    assert.deepEqual(updated, [1]);
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = originalWarn;
  }
});
