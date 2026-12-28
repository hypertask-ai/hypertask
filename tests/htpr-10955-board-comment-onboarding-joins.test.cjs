const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadWithQuery(file, model, method, result, stubs = {}) {
  const calls = [];
  const { default: subject } = loadModule(file, {
    "@/lib/prisma": {
      default: {
        [model]: {
          [method]: async (query) => {
            calls.push(query);
            return result;
          },
        },
      },
    },
    ...stubs,
  });
  return { subject, calls };
}

function createResponse() {
  return {
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("getProjectById joins visible sections and keeps the access scope", async () => {
  const project = { id: 15, section: [{ id: 1 }] };
  const { subject, calls } = loadWithQuery(
    "src/utils/controllers/projects/getById.ts",
    "project",
    "findFirst",
    project,
    {
      "@/lib/auth/agentScope": { agentScopeEnforced: () => false },
      "@/utils/controllers/notifications/visibleInboxScope": {
        visibleUserInboxWhere: () => ({}),
      },
    },
  );

  assert.equal(await subject(15, 7), project);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relationLoadStrategy, "join");
  assert.deepEqual(calls[0].where, {
    id: 15,
    OR: [{ ownerId: 7 }, { members: { some: { userId: 7, agentId: null } } }],
  });
  assert.deepEqual(calls[0].include.section.where, {
    deleted: false,
    visibility: true,
  });
});

test("getProjectMinimal joins owner, members and AI instructions", async () => {
  const project = { id: 15, owner: {}, members: [], ai_custom_instructions: [] };
  const { subject, calls } = loadWithQuery(
    "src/utils/controllers/projects/getProjectMinimal.ts",
    "project",
    "findFirst",
    project,
  );

  assert.deepEqual(await subject("Roadmap"), { status: 200, json: project });
  assert.deepEqual(calls, [
    {
      relationLoadStrategy: "join",
      where: { name: "Roadmap", status: "Normal" },
      include: { owner: true, members: true, ai_custom_instructions: true },
    },
  ]);
});

test("comments getAll GET joins task, assignees and project", async () => {
  const comments = [{ id: 1, task: { assignees: [], project: { id: 15 } } }];
  const { subject, calls } = loadWithQuery(
    "src/utils/controllers/comments/getAll.ts",
    "comment",
    "findMany",
    comments,
  );
  const response = createResponse();

  await subject({ method: "GET", query: { userId: "7" } }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body, comments);
  assert.deepEqual(calls, [
    {
      relationLoadStrategy: "join",
      include: {
        task: {
          include: { assignees: { where: { userId: 7 } }, project: true },
        },
      },
      where: { NOT: { creatorId: 7 } },
    },
  ]);
});

test("completeOnboardingStep1 POST joins settings and provisions the session user", async () => {
  const user = { id: 7, UserSetting: { favorites: [] } };
  const workspace = { Team: { id: "team-1" }, Project: null };
  const provisioned = [];
  const userQueries = [];
  const { POST } = loadModule("src/app/api/users/completeOnboardingStep1/route.ts", {
    "@/lib/prisma": {
      default: {
        user: {
          findUnique: async (query) => {
            userQueries.push(query);
            return user;
          },
        },
        team: { findFirst: async () => null },
      },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/users/provisionFirstWorkspace": {
      provisionFirstWorkspace: async (...args) => {
        provisioned.push(args);
        return workspace;
      },
    },
  });
  const response = await POST(
    new NextRequest("https://example.invalid/api/users/completeOnboardingStep1", {
      method: "POST",
      body: JSON.stringify({ teamTitle: "Team", companySize: "Just me", companyRole: "Freelancer" }),
    }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { response: workspace });
  assert.equal(provisioned.length, 1);
  assert.equal(provisioned[0][0], user);
  assert.deepEqual(userQueries, [
    {
      relationLoadStrategy: "join",
      where: { id: 7 },
      include: { UserSetting: { include: { user: true, favorites: true } } },
    },
  ]);
});
