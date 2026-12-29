const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-11160-real-user-lookup-errors";
const flagOn = stubFlags({ [FLAG]: true });

const record = { id: 7, uid: "uid-7", displayName: "Real Person", photoURL: null, email: "person@example.test", accountId: "account-7" };
const outage = () => Object.assign(new Error("Can't reach database server at db.internal:5432"), { name: "PrismaClientKnownRequestError", code: "P1001" });
const lookups = [
  ["the database fails", async () => { throw outage(); }, { code: "P1001" }],
  ["the user row is missing", async () => null, { message: "Signed-in user record not found" }],
  ["the user is found", async () => record, null],
];
const passthroughScope = {
  withAgentScopeRequest: (_request, run) => run(),
  prepareAgentScope: async () => {},
  agentScopeEnforced: () => false,
  recordAgentBoardScopeMiss: () => {},
};
const signedIn = { getSessionUser: async () => ({ userId: 7, teamScope: null }) };

test("a found user is returned unchanged", async () => {
  const { loadSessionUserRecord } = loadModule("src/lib/auth/sessionUserRecord.ts", {
    "@/lib/flags": flagOn,
    "@/lib/prisma": { default: { user: { findUnique: async ({ where }) => where.id === 7 ? record : null } } },
  });
  assert.deepEqual(await loadSessionUserRecord(7), record);
});

test("a database error reaches the caller as the original error", async () => {
  const error = outage();
  const { loadSessionUserRecord } = loadModule("src/lib/auth/sessionUserRecord.ts", {
    "@/lib/flags": flagOn,
    "@/lib/prisma": { default: { user: { findUnique: async () => { throw error; } } } },
  });
  await assert.rejects(loadSessionUserRecord(7), (caught) => caught === error);
});

for (const [name, findUnique] of lookups.slice(0, 2)) {
  test(`with the flag off the placeholder user returns when ${name}`, async () => {
    const { loadSessionUserRecord } = loadModule("src/lib/auth/sessionUserRecord.ts", {
      "@/lib/flags": stubFlags({ [FLAG]: false }),
      "@/lib/prisma": { default: { user: { findUnique } } },
    });
    assert.deepEqual(await loadSessionUserRecord(7), { id: 7 });
  });

  test(`a failed flag read never yields a placeholder user when ${name}`, async () => {
    const { loadSessionUserRecord } = loadModule("src/lib/auth/sessionUserRecord.ts", {
      "@/lib/flags": stubFlags({ [FLAG]: () => { throw outage(); } }),
      "@/lib/prisma": { default: { user: { findUnique } } },
    });
    await assert.rejects(loadSessionUserRecord(7));
  });
}

for (const [name, findUnique, failure] of lookups) {
  test(`board update ${failure ? "writes nothing" : "saves as the real user"} when ${name}`, async () => {
    const actors = [];
    const { POST } = loadModule("src/lib/api/project-writes/update.ts", {
      "@/lib/auth/agentScope": passthroughScope,
      "@/lib/auth/getSessionUser": signedIn,
      "@/lib/flags": flagOn,
      "@/lib/prisma": { default: { user: { findUnique } } },
      "@/utils/controllers/projects/update": { default: async (...args) => { actors.push(args[4]); return { status: 200, json: {} }; } },
    });
    const pending = POST({ headers: new Headers(), json: async () => ({ projectId: 15, title: "New" }) });
    if (failure) await assert.rejects(pending, failure);
    else assert.equal((await pending).status, 200);
    assert.deepEqual(actors, failure ? [] : [record]);
  });

  for (const [file, field, body] of [
    ["src/pages/api/priority/setPriority.ts", "priority", { taskId: 10, priority_index: 2, Priority_Value: "High" }],
    ["src/pages/api/estimate/setEstimate.ts", "estimate", { taskId: 10, estimate_index: 2, estimate_value: "M" }],
  ]) {
    test(`${field} ${failure ? "writes nothing and hides internals" : "saves as the real user"} when ${name}`, async (t) => {
      t.mock.method(console, "error", () => {});
      const writes = [];
      const activities = [];
      const write = async (query) => { writes.push(query.data); return query.data; };
      const activity = { default: ({ userObj, fromUser }) => { activities.push(userObj ?? fromUser); } };
      const handler = loadModule(file, {
        "@/lib/auth/agentScope": passthroughScope,
        "@/lib/auth/resolveActingAgent": {},
        "@/utils/controllers/tasks/assertTaskAccess": {},
        "@/lib/auth/getSessionUser": signedIn,
        "@/lib/flags": flagOn,
        "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
        "@/utils/controllers/activities/CreatePriorityActivity": activity,
        "@/utils/controllers/activities/createEstimateActivity": activity,
        "@/lib/prisma": { default: {
          user: { findUnique },
          task: { findFirst: async () => ({ id: 10, projectId: 1, sectionId: 5, [field]: null }) },
          [field]: { create: write },
        } },
      }).default;
      const response = { status(code) { this.statusCode = code; return this; }, json(payload) { this.body = payload; return this; } };
      await handler({ method: "POST", headers: {}, body }, response);
      assert.equal(response.statusCode, failure ? 500 : 200);
      if (failure) assert.deepEqual(response.body, { message: "Internal server error" });
      assert.deepEqual(writes.map((data) => data.addedByUserId), failure ? [] : [7]);
      assert.deepEqual(activities, failure ? [] : [record]);
    });
  }
}

test("a login with no reachable board resolves to null", async () => {
  const { resolveLoginBoard } = loadModule("src/utils/controllers/demo/resolveLoginBoard.ts", {
    "@/lib/prisma": { default: { project: { findFirst: async () => null } } },
  });
  for (const previousBoard of [undefined, null, "", "project-42|&|"]) {
    assert.equal(await resolveLoginBoard(7, previousBoard), null);
  }
});

test("the root page always redirects a signed-in user", async (t) => {
  t.mock.method(console, "log", () => {});
  const { default: proxy } = loadModule("src/proxy.ts", {
    "./utils/edgeHelpers": { isValidUser: (raw) => ({ isValid: !!raw, user: raw ? JSON.parse(raw) : null }) },
    "./utils/serverActions": {},
    "./utils/helperFunctions/helperFunctions": { canAccessTrialPage: () => true },
    "@/lib/telemetry/signupAnalytics": { recordServerCapture: () => {} },
    "@/lib/auth/sessionEdge": { verifySessionEdge: async () => ({ id: 7 }) },
    "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
    "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "verified", id: 7 }) },
  });
  for (const [onboarded, previousBoard, landing] of [
    [true, "project-42|&|my-view", "/project?id=42&view=my-view"],
    [true, "project-42|&|", "/project?id=42"],
    [true, "|&|my-view", "/project"],
    [true, null, "/project"],
    [false, "project-42|&|my-view", "/onboarding"],
    [false, null, "/onboarding"],
  ]) {
    const user = JSON.stringify({ id: 7, UserSetting: { onboardingTourStatus: onboarded } });
    const cookies = { ht_session: "session", nookies_user: user, ...(previousBoard ? { previousBoard } : {}) };
    const response = await proxy(new NextRequest("https://app.hypertask.ai/", {
      headers: { Cookie: Object.entries(cookies).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("; ") },
    }));
    const location = new URL(response.headers.get("location"));
    assert.equal(location.pathname + location.search, landing);
  }
});
