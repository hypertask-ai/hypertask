const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const fail = async () => { throw new Error("read failed"); };
const post = (body) => new NextRequest("https://example.test/api", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

function firstReadWaitsForSecond(first, second) {
  let secondStarted;
  const started = new Promise((resolve) => { secondStarted = resolve; });
  return [async () => { await started; return first; }, async () => { secondStarted(); return second; }];
}

async function outcome(context, pending) {
  context.mock.method(console, "error", () => {});
  const response = await pending;
  return [response.status, (await response.json()).error];
}

const code = { user_id: 6, used: false, expires_at: new Date(Date.now() + 60_000) };

function bindAgent(readCode, readAgent, agentId = "agent-1") {
  const { POST } = loadModule("src/app/api/oauth/authorization-code/agent/route.ts", {
    "next/headers": {},
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 6 } }) },
    "@/lib/prisma": { default: {
      oAuthAuthorizationCode: { findUnique: readCode, updateMany: async () => ({ count: 1 }) },
      agent: { findFirst: readAgent },
    } },
  });
  return POST(post({ code: "c-1", agentId }));
}

test("agent binding overlaps the code and agent reads", async () => {
  const response = await bindAgent(...firstReadWaitsForSecond(code, { id: "agent-1" }));
  assert.deepEqual(await response.json(), { success: true, agentId: "agent-1" });
});

test("agent binding reports code errors before agent errors", async (context) => {
  for (const [readCode, readAgent, ...expected] of [
    [async () => null, fail, 404, "Authorization code does not exist"],
    [async () => ({ ...code, user_id: 7 }), fail, 403, "Forbidden"],
    [async () => ({ ...code, used: true }), fail, 409, "Authorization code has already been used"],
    [async () => ({ ...code, expires_at: new Date(0) }), fail, 409, "Authorization code has expired"],
    [fail, async () => null, 500, "Internal server error"],
    [async () => code, fail, 500, "Internal server error"],
    [async () => code, async () => null, 400, "Invalid or revoked agent"],
  ]) assert.deepEqual(await outcome(context, bindAgent(readCode, readAgent)), expected);
  assert.deepEqual(await outcome(context, bindAgent(async () => code, fail, "")), [200, undefined]);
});

const view = { id: "v-1", userId: 6, visibility: "Private", projectIds: [10], createdAt: new Date(0), updatedAt: new Date(0) };

function patchView(body, readView, readProjects) {
  const { PATCH } = loadModule("src/app/api/calendar/views/[id]/route.ts", {
    "@prisma/client": { Prisma: { DbNull: null }, SortingMode: { Manual: "Manual" }, SortingOrder: { Ascending: "Ascending" } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/utils/controllers/projects/getAllMinimal": { extraMinimalProjectWhere: () => ({}) },
    "@/lib/prisma": { default: {
      calendar_View: { findUnique: readView, update: async ({ data }) => ({ ...view, ...data }) },
      project: { findMany: readProjects },
    } },
  });
  return PATCH(post(body), { params: Promise.resolve({ id: "v-1" }) });
}

test("sharing a calendar view overlaps the view and board access reads", async () => {
  const response = await patchView({ visibility: "Public" }, ...firstReadWaitsForSecond(view, [{ id: 10 }]));
  assert.equal((await response.json()).view.visibility, "Public");
});

test("calendar view updates keep their error order", async (context) => {
  const share = { visibility: "Public" };
  const rename = { title: "Renamed" };
  const own = (changes) => async () => ({ ...view, ...changes });
  for (const [body, readView, readProjects, ...expected] of [
    ["{", async () => null, fail, 404, "Calendar view not found"],
    [share, async () => null, fail, 404, "Calendar view not found"],
    ["{", own({ userId: 7 }), fail, 403, "Only the owner can modify this view"],
    [share, own({ userId: 7 }), fail, 403, "Only the owner can modify this view"],
    ["{", own(), fail, 400, "Invalid JSON"],
    [{}, own(), fail, 400, "Invalid calendar view update"],
    [share, own({ projectIds: [] }), fail, 400, "A shared view must include a board"],
    [share, own(), fail, 500, "Internal server error"],
    [rename, own(), fail, 200, undefined],
    [rename, own(share), async () => [], 403, "You cannot share a view containing inaccessible boards"],
  ]) assert.deepEqual(await outcome(context, patchView(body, readView, readProjects)), expected);
});

function sendFeedback(readUser, readMembers) {
  const events = [];
  const { POST } = loadModule("src/app/api/feedback/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/realtime/server": {},
    "@/lib/storage/hypertasksS3": {},
    "@/utils/controllers/assignees/assign": { default: async (_user, recipientId) => { events.push(recipientId); return { status: 200 }; } },
    "@/utils/controllers/tasks/createTaskCore": { createProvisionedTaskCore: async () => { events.push("created"); return { task: { id: 99 } }; } },
    "@/lib/prisma": { default: {
      user: { findUnique: readUser },
      project: { findFirst: async () => ({ uniqueIdentifier: "HTPR", ownerId: 8, section: [{ id: 4389 }] }) },
      label: { findFirst: async () => ({ id: "label" }) },
      member: { findMany: readMembers },
    } },
  });
  return { events, response: POST(post({ text: "Broken" })) };
}

test("feedback overlaps the member read and keeps its failure order", async (context) => {
  const user = { id: 6, email: "ann@example.test" };
  const sent = sendFeedback(...firstReadWaitsForSecond(user, [{ userId: 8 }, { userId: 9 }]));
  assert.deepEqual(await outcome(context, sent.response), [200, undefined]);
  assert.deepEqual(sent.events, ["created", 8, 9]);
  for (const [readUser, events] of [[async () => user, ["created"]], [async () => null, []]]) {
    const failed = sendFeedback(readUser, fail);
    assert.deepEqual(await outcome(context, failed.response), [500, "Unable to send feedback"]);
    assert.deepEqual(failed.events, events);
  }
});
