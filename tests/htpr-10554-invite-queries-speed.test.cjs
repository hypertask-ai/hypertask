const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("getInviteFromProjectId skips the email check when verified and joins its project and invite reads", async () => {
  const calls = { project: [], invite: [], emailChecks: 0 };
  const { getInviteFromProjectId } = loadModule("src/utils/api/invite/generatePublicInviteController.ts", {
    "@/lib/prisma": { default: {
      project: { findUnique: async (args) => { calls.project.push(args); return { id: 20, ownerId: 7, project_view: {} }; } },
      invite: { findFirst: async (args) => { calls.invite.push(args); return { id: "i1", uses: -1, project: { name: "Board" } }; } },
    } },
    "@/lib/auth/unverifiedEmailAccount": { unverifiedEmailAccount: async () => { calls.emailChecks += 1; return "blocked"; } },
    "@/pages/api/invite/createInviteLink": { generateInviteLink: async () => "https://invite.test/1", setViewSlug: () => undefined },
    "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {} },
    "@/lib/telemetry/inviteAnalytics": { enqueueInviteSent: async () => null },
  });

  const result = await getInviteFromProjectId(20, 7, { emailVerified: true });
  assert.deepEqual(result, { inviteLink: "https://invite.test/1", amountUsed: 0 });
  assert.equal(calls.emailChecks, 0);
  assert.equal(calls.project[0].relationLoadStrategy, "join");
  assert.equal(calls.invite[0].relationLoadStrategy, "join");
});

function publicInviteMocks() {
  const calls = { projectFindFirst: [], inviteFindFirst: [], inviteUpdate: [], inviteCreate: [], getInvite: [], getMemberAndOwner: 0 };
  const mocks = {
    "@/lib/prisma": { default: {
      project: {
        findFirst: async (args) => {
          calls.projectFindFirst.push(args);
          return { id: 20, ownerId: 7, project_view: {} };
        },
      },
      invite: {
        findFirst: async (args) => { calls.inviteFindFirst.push(args); return null; },
        update: async (args) => { calls.inviteUpdate.push(args); return {}; },
        create: async (args) => { calls.inviteCreate.push(args); return { id: "new", uses: -1, project: { name: "Board" } }; },
      },
      $transaction: async (callback) => callback({ invite: {
        create: async (args) => { calls.inviteCreate.push(args); return { id: "new", uses: -1, project: { name: "Board" } }; },
      } }),
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/auth/unverifiedEmailAccount": { unverifiedEmailAccount: async () => "allowed" },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => { calls.getMemberAndOwner += 1; return [7]; } },
    "@/utils/api/invite/generatePublicInviteController": { getInviteFromProjectId: async (...args) => {
      calls.getInvite.push(args);
      return { inviteLink: "https://invite.test/1", amountUsed: 0 };
    } },
    "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined },
    "./createInviteLink": { generateInviteLink: async () => "https://invite.test/1", setViewSlug: () => undefined },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {} },
    "@/lib/telemetry/inviteAnalytics": { enqueueInviteSent: async () => null },
  };
  return { calls, mocks };
}

function response() {
  return { code: 0, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}

test("generatePublicInvite GET selects only the project id and trusts the route email check", async () => {
  const { calls, mocks } = publicInviteMocks();
  const handler = loadModule("src/pages/api/invite/generatePublicInvite.ts", mocks).default;
  const res = response();
  await handler({ method: "GET", headers: {}, query: { projectId: "20" } }, res);
  assert.equal(res.code, 200);
  assert.deepEqual(calls.projectFindFirst[0].select, { id: true });
  assert.equal(calls.getInvite[0][2].emailVerified, true);
  assert.equal(calls.getMemberAndOwner, 1);
});

test("generatePublicInvite POST joins its project and invite create queries", async () => {
  const { calls, mocks } = publicInviteMocks();
  const handler = loadModule("src/pages/api/invite/generatePublicInvite.ts", mocks).default;
  const res = response();
  await handler({ method: "POST", headers: {}, body: { projectId: 20 } }, res);
  assert.equal(res.code, 200);
  assert.equal(calls.projectFindFirst[0].relationLoadStrategy, "join");
  assert.equal(calls.inviteCreate[0].relationLoadStrategy, "join");
});

test("cancelInvite joins its invite and notification reads", async () => {
  const calls = { invite: [], notificationInvite: [] };
  const handler = loadModule("src/pages/api/invite/cancelInvite.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 20 }) },
      invite: {
        findFirst: async (args) => { calls.invite.push(args); return { id: "i1" }; },
        deleteMany: async () => ({}),
      },
      notification_Invite: {
        findFirst: async (args) => { calls.notificationInvite.push(args); return { notificationId: 1 }; },
        deleteMany: async () => ({}),
      },
      notification: { delete: async () => ({}) },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [7] },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  }).default;
  const res = response();
  await handler({ method: "POST", headers: {}, body: { projectId: 20, email: "a@example.test" } }, res);
  assert.equal(res.code, 200);
  assert.equal(calls.invite[0].relationLoadStrategy, "join");
  assert.equal(calls.notificationInvite[0].relationLoadStrategy, "join");
});

test("reSendInvite joins its user, invite read and invite create queries", async () => {
  const calls = { user: [], inviteRead: [], inviteCreate: [] };
  let existing = null;
  const handler = loadModule("src/pages/api/invite/reSendInvite.ts", {
    "@/lib/prisma": { default: {
      user: { findUnique: async (args) => {
        calls.user.push(args);
        return { id: 7, displayName: "A", email: "a@example.test", userPicture: null };
      } },
      invite: {
        findFirst: async (args) => { calls.inviteRead.push(args); return existing; },
        create: async (args) => {
          calls.inviteCreate.push(args);
          return { id: "i2", userId: 7, project: { title: "Board", project_view: {} } };
        },
      },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/auth/unverifiedEmailAccount": { unverifiedEmailAccount: async () => "allowed" },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [7] },
    "./cancelInvite": { cancelInvite: async () => {} },
    "./createInviteLink": {
      createNotification: async () => {},
      generateInviteLink: async () => "https://invite.test/i2",
      setViewSlug: () => undefined,
    },
    "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined },
    "@/utils/controllers/notifications/sendNotification": { sendEmailNotification: async () => true },
    "@/lib/telemetry/analyticsIntents": { enqueueOutsideSaveAndProcessSoon: async () => {} },
    "@/lib/telemetry/inviteAnalytics": { enqueueInviteSent: async () => null },
  }).default;

  const readRes = response();
  await handler({ headers: {}, body: { projectId: 20, email: "b@example.test" } }, readRes);
  assert.equal(readRes.code, 200);
  assert.equal(calls.user[0].relationLoadStrategy, "join");
  assert.equal(calls.inviteRead[0].relationLoadStrategy, "join");

  existing = { id: "i1", userId: 7, project: { title: "Board", project_view: {} } };
  const writeRes = response();
  await handler({ headers: {}, body: { projectId: 20, email: "b@example.test" } }, writeRes);
  assert.equal(calls.inviteCreate[0].relationLoadStrategy, "join");
});
