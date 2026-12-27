const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function recorder(calls, name, result) {
  return async (args) => {
    calls[name] = args;
    return result;
  };
}

function unexpectedCall() {
  throw new Error("unexpected call");
}

function postRequest(path, body) {
  return new NextRequest(`https://app.hypertask.ai${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function aiRouteStubs(calls) {
  return {
    ai: { generateText: unexpectedCall, Output: {}, NoObjectGeneratedError: class {}, NoOutputGeneratedError: class {} },
    "@/lib/prisma": { default: { task: { findFirst: recorder(calls, "task", null) } } },
    "@/lib/net/downloadWithoutBrotli": { downloadWithoutBrotli: undefined },
    "@/lib/errors/reportError": { reportError: unexpectedCall },
    "@/lib/ai/prompts/registry": { renderPrompt: () => "Fixture prompt" },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/app/api/ai/_lib/allowanceRefusal": { warnIfAllowanceRefused: () => null },
    "@/app/api/ai/_lib/editorAi": {
      errorMessage: (error) => error.message,
      getCurrentUserFromCookies: async () => ({ id: 6 }),
      selectTaskWriterModel: unexpectedCall,
    },
    "@/app/api/ai/_lib/modelProvider": {
      resolveAiModel: unexpectedCall,
      configureAiModelUsage: unexpectedCall,
      providerOptionsForAiModel: unexpectedCall,
      aiUsageProviderForCredential: unexpectedCall,
    },
    "@/app/api/ai/_lib/byokKeys": {
      getAiDefaultModelContext: unexpectedCall,
      resolveAutomaticAiModel: unexpectedCall,
      getTeamGatewayApiKey: unexpectedCall,
    },
    "@/app/api/ai/_lib/promptCache": { cachedInstructionsForUser: unexpectedCall },
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: unexpectedCall, isSessionNoise: unexpectedCall },
    "@/app/api/ai/_lib/systemModelLadder": { resolveSystemModel: unexpectedCall },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  };
}

for (const name of ["suggest-reply", "task-questions"]) {
  test(`POST /api/ai/${name} joins the task read and returns 404 for a missing task without calling AI`, async () => {
    const calls = {};
    const { POST } = loadModule(`src/app/api/ai/${name}/route.ts`, aiRouteStubs(calls));

    const response = await POST(postRequest(`/api/ai/${name}`, { taskId: 50 }));

    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "Task not found" });
    assert.equal(calls.task.relationLoadStrategy, "join");
    assert.equal(calls.task.where.id, 50);
  });
}

test("POST /api/feedback joins the destination board read and files the ticket in its section", async () => {
  const calls = {};
  const { POST } = loadModule("src/app/api/feedback/route.ts", {
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ id: 6, displayName: "Reporter", email: "reporter@example.test" }) },
      project: {
        findFirst: recorder(calls, "project", {
          uniqueIdentifier: "HTPR",
          ownerId: 7,
          section: [{ id: 4389, section_title: "Backlog" }],
        }),
      },
      label: { findFirst: async ({ where }) => ({ id: where.value }), create: unexpectedCall },
      member: { findMany: async () => [] },
      notification: { create: unexpectedCall },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/realtime/server": { broadcastInboxChange: unexpectedCall },
    "@/lib/storage/hypertasksS3": { HYPERTASKS_STORAGE_PUBLIC_BASE_URL: "https://storage.example.test" },
    "@/utils/controllers/assignees/assign": { default: async () => ({ status: 200, json: { body: [] } }) },
    "@/utils/controllers/tasks/createTaskCore": {
      createProvisionedTaskCore: recorder(calls, "created", { task: { id: 50 } }),
    },
  });

  const response = await POST(postRequest("/api/feedback", { text: "Something is broken" }));

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  assert.equal(calls.project.relationLoadStrategy, "join");
  assert.equal(calls.project.where.id, 15);
  assert.equal(calls.created.sectionId, 4389);
  assert.equal(calls.created.sectionTitle, "Backlog");
});
