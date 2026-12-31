const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: tick } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

function fixture({ existingRows = true } = {}) {
  const calls = [];
  const held = new Map();
  const op = (name, value) => async (args) => {
    calls.push({ name, args });
    if (held.has(name)) await held.get(name).promise;
    return typeof value === "function" ? value(args) : value;
  };
  const hold = (...names) => {
    for (const name of names) held.set(name, Promise.withResolvers());
    return () => names.forEach((name) => held.get(name).resolve());
  };
  const prisma = {
    project: { findFirst: op("project.findFirst", { id: 20, teamId: "team", owner: { email: "owner@example.test" }, members: [] }) },
    invite: {
      findMany: op("invite.findMany", []),
      create: op("invite.create", { id: "i1", userId: 7, invitedBy: { displayName: "A", email: "a@example.test" }, project: { title: "Board" } }),
    },
    team: { findFirst: op("team.findFirst", { googleAccount: { userId: 7 }, members: [{ user: { email: "mate@example.test" } }] }) },
    user: {
      findUnique: op("user.findUnique", { email: "owner@example.test" }),
      findFirst: op("user.findFirst", ({ where }) => ({ "mate@example.test": { id: 8 }, "self@example.test": { id: 7 } })[where.email] ?? null),
    },
    member: { create: op("member.create", { id: 1 }) },
    notification: { create: op("notification.create", { id: 30 }), update: op("notification.update", {}) },
    user_Notification_Invites: {
      findFirst: op("row.findFirst", ({ where }) => existingRows ? { id: where.userId * 10 } : null),
      create: op("row.create", ({ data }) => ({ id: data.userId * 100 })),
    },
    notification_Invite: { create: op("notificationInvite.create", { id: 40 }) },
  };
  prisma.$transaction = async (run) => run(prisma);
  const api = loadModule("src/pages/api/invite/createInviteLink.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/agents/delegatedAccess": { assertAgentBoardInviteScope: async () => {} },
    "@/lib/telemetry/analyticsIntents": { enqueueOutsideSaveAndProcessSoon: async () => {}, processAnalyticsIntentSoon: () => {} },
    "@/lib/telemetry/inviteAnalytics": { enqueueInviteSent: async () => null, enqueueMemberJoined: async () => null },
    "@/utils/controllers/logs/createLog": { default: async () => {} },
    "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined },
    "@/utils/controllers/notifications/sendNotification": { sendEmailNotification: async () => false },
    "@/lib/demo/guestGuard": { isGuestRequest: async () => false },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [7] },
    "@/lib/auth/unverifiedEmailAccount": { unverifiedEmailAccount: async () => "allowed" },
  });
  const argsOf = (name) => calls.filter((call) => call.name === name).map((call) => call.args);
  return { api, argsOf, hold, names: () => calls.map((call) => call.name) };
}

test("inviting a new person and a teammate joins the relation queries", async () => {
  const { api, argsOf } = fixture();
  const result = await api.addMemberController(7, 20, ["new@example.test", "mate@example.test"]);
  assert.deepEqual(result, { status: 200, json: ["new@example.test", "mate@example.test"] });
  for (const name of ["project.findFirst", "invite.create", "member.create", "team.findFirst"]) {
    assert.equal(argsOf(name).length, 1, name);
    assert.equal(argsOf(name)[0].relationLoadStrategy, "join", name);
  }
  assert.deepEqual(argsOf("member.create")[0].data, { userId: 8, projectId: 20 });
  assert.deepEqual(argsOf("team.findFirst")[0].include.members, { select: { user: { select: { email: true } } } });
});

test("pending invites and team emails load together", async () => {
  const { api, hold, names } = fixture();
  const release = hold("invite.findMany", "team.findFirst");
  const pending = api.addMemberController(7, 20, ["mate@example.test"]);
  await tick();
  assert.deepEqual(names().slice(1).sort(), ["invite.findMany", "team.findFirst"]);
  release();
  assert.equal((await pending).status, 200);
});

test("the notification and both invite rows start together and link up", async () => {
  const { api, argsOf, hold, names } = fixture();
  const release = hold("notification.create", "row.findFirst");
  const pending = api.createNotification("mate@example.test", "https://invite.test/1", 7, "i1", 20);
  await tick();
  assert.deepEqual(names().slice(1).sort(), ["notification.create", "row.findFirst", "row.findFirst"]);
  release();
  assert.equal(await pending, true);
  for (const args of argsOf("row.findFirst")) {
    assert.deepEqual(args.select, { id: true });
    assert.equal(args.include, undefined);
  }
  assert.deepEqual(argsOf("notificationInvite.create")[0].data, {
    userIdBy: 70, userIdTo: 80, inviteId: "i1", inviteURL: "https://invite.test/1", notificationId: 30,
  });
});

test("inviting your own address creates one invite row and uses it for both sides", async () => {
  const { api, argsOf } = fixture({ existingRows: false });
  await api.createNotification("self@example.test", "https://invite.test/1", 7, "i1", 20);
  assert.equal(argsOf("row.create").length, 1);
  assert.deepEqual(argsOf("row.create")[0].select, { id: true });
  const { userIdBy, userIdTo } = argsOf("notificationInvite.create")[0].data;
  assert.deepEqual([userIdBy, userIdTo], [700, 700]);
});
