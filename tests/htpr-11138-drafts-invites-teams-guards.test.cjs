const assert = require("node:assert/strict");
const test = require("node:test");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

const DELETE_DRAFTS_GUARD = "htpr-11138-delete-drafts-guard";

const load = (file, prisma, stubs = {}) => loadModule(`src/pages/api/${file}.ts`, {
  "@/lib/prisma": { default: prisma },
  "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
  "@/lib/flags": stubFlags({ [DELETE_DRAFTS_GUARD]: true }),
  "@/lib/auth/unverifiedEmailAccount": { unverifiedEmailAccount: async () => "allowed" },
  "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [7] },
  "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) },
  "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined },
  ...stubs,
}).default;

async function send(handler, body, method = "POST") {
  const result = { status: undefined, body: undefined };
  const res = {
    status(code) { result.status = code; return res; },
    json(value) { result.body = value; return res; },
  };
  await handler({ method, headers: {}, body }, res);
  return result;
}

const fail = async () => { throw new Error("unavailable"); };

test("discarding a draft needs a valid task and draft type, and deletes only that draft", async () => {
  const deletes = [];
  const prisma = { drafts: { deleteMany: async (args) => { deletes.push(args); return { count: 1 }; } } };
  const handler = load("drafts/deleteDrafts", prisma);
  for (const body of [
    undefined,
    {},
    { draftType: "Comment" },
    { taskId: 101 },
    { taskId: null, draftType: "Comment" },
    { taskId: "abc", draftType: "Comment" },
    { taskId: { gt: 0 }, draftType: "Comment" },
    { taskId: 101, draftType: "Everything" },
  ]) {
    assert.equal((await send(handler, body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(deletes, []);
  assert.equal((await send(handler, { taskId: 101, draftType: "Comment", userId: 999 })).status, 200);
  assert.deepEqual(deletes, [{ where: { type: "Comment", taskId: 101, userId: 7 } }]);
  const unguarded = load("drafts/deleteDrafts", prisma, { "@/lib/flags": stubFlags({ [DELETE_DRAFTS_GUARD]: false }) });
  assert.equal((await send(unguarded, { taskId: "101", draftType: "Comment" })).status, 200);
});

test("an autosave without a base timestamp still needs a reachable, live task", async () => {
  const access = { members: { some: { userId: 7 } } };
  const lookups = [];
  const upserts = [];
  const live = { id: 101, projectId: 15, status: "Normal", updatedAt: new Date(), createdAt: new Date(0) };
  const autosave = (task) => send(callAppRoute(loadModule("src/app/api/drafts/updateDraft/route.ts", {
    "@/lib/prisma": { default: {
      task: { findFirst: async (args) => { lookups.push(args.where); return task; } },
      drafts: { upsert: async (args) => { upserts.push(args); return args.create; } },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => access },
  })), { content: "<p>x</p>", taskId: 101, type: "Comment", projectId: 999 });

  for (const task of [null, { ...live, status: "Deleted" }]) {
    assert.deepEqual(await autosave(task), { status: 200, body: { skipped: true, stale: true } });
  }
  assert.deepEqual(lookups[0], { id: 101, project: access });
  assert.deepEqual(upserts, []);
  assert.equal((await autosave(live)).body.projectId, 15);
  assert.equal(upserts[0].update.projectId, 15);
});

test("team requests answer 500 when the database or Stripe fails", async () => {
  const create = (createTeam, createCustomer) => load("teams/create", {
    googleAccount: { findFirst: async () => ({ id: "google-1" }) },
    team: { create: createTeam, update: async () => ({}) },
    team_Activity: { create: async () => ({}) },
    user_Activity: { update: async () => ({}) },
    user: { findUnique: async () => ({ displayName: "A" }) },
  }, {
    "@/lib/subscription": { stripe: { customers: { create: createCustomer } } },
    "@/utils/controllers/logs/createLog": { default: async () => {} },
  });
  const failed = { status: 500, body: { message: "Failed to create team" } };
  assert.deepEqual(await send(create(fail, async () => ({ id: "cus_1" })), { teamTitle: "Acme" }), failed);
  assert.deepEqual(await send(create(async () => ({ id: "team-1", title: "Acme" }), fail), { teamTitle: "Acme" }), failed);

  const lookup = callAppRoute(loadModule("src/app/api/teams/getByUserId/route.ts", {
    "@/lib/prisma": { default: { team: { findFirst: fail } } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
  }));
  assert.deepEqual(await send(lookup, undefined, "GET"), { status: 500, body: { message: "Failed to load team" } });
});

test("resending an invite that no longer exists answers 404 and sends nothing", async () => {
  const effects = [];
  const record = (name) => async () => { effects.push(name); };
  const handler = callAppRoute(loadModule("src/app/api/invite/reSendInvite/route.ts", {
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ id: 7, displayName: "A", email: "a@example.test", userPicture: null }) },
      invite: { findFirst: async () => null, create: record("create") },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/auth/unverifiedEmailAccount": { unverifiedEmailAccount: async () => "allowed" },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [7] },
    "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined },
    "@/pages/api/invite/cancelInvite": { cancelInvite: record("cancel") },
    "@/pages/api/invite/createInviteLink": { createNotification: record("notification"), generateInviteLink: record("link"), setViewSlug: () => undefined },
    "@/utils/controllers/notifications/sendNotification": { sendEmailNotification: record("email") },
    "@/lib/telemetry/analyticsIntents": { enqueueOutsideSaveAndProcessSoon: record("analytics") },
    "@/lib/telemetry/inviteAnalytics": { enqueueInviteSent: record("analytics") },
  }));
  assert.deepEqual(await send(handler, { projectId: 20, email: "gone@example.test" }), { status: 404, body: { message: "Invite not found" } });
  assert.deepEqual(effects, []);
});

async function resetLink({ links = [], status = "Normal", createFails = false } = {}) {
  let saved = links;
  const handler = load("invite/generatePublicInvite", {
    project: {
      findFirst: async ({ where }) => where.id === 20 && (where.status ?? status) === status ? { id: 20, ownerId: 7 } : null,
    },
    $transaction: async (run) => {
      const draft = structuredClone(saved);
      const result = await run({ invite: {
        updateMany: async ({ where, data }) => {
          for (const link of draft) {
            if (Object.entries(where).every(([key, value]) => link[key] === value)) Object.assign(link, data);
          }
        },
        create: async ({ data }) => {
          if (createFails) await fail();
          draft.push({ ...data, id: "new" });
          return { ...data, id: "new", project: { name: "Board" } };
        },
      } });
      saved = draft;
      return result;
    },
  }, {
    "@/utils/api/invite/generatePublicInviteController": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "./createInviteLink": { generateInviteLink: async (id) => id, setViewSlug: () => undefined },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {} },
    "@/lib/telemetry/inviteAnalytics": { enqueueInviteSent: async () => "intent" },
  });
  const result = await send(handler, { projectId: 20 });
  return { status: result.status, active: saved.filter((link) => !link.expired).map((link) => link.id) };
}

const publicLink = (id, extra) => ({ id, projectId: 20, key: "public", uses: -1, expired: false, ...extra });

test("resetting the public link leaves exactly one active link on that board", async () => {
  assert.deepEqual(await resetLink(), { status: 200, active: ["new"] });
  const links = [publicLink("old-1"), publicLink("old-2"), publicLink("other", { projectId: 21 }), publicLink("email", { key: "SOME-KEY" })];
  assert.deepEqual(await resetLink({ links }), { status: 200, active: ["other", "email", "new"] });
});

test("a failed or refused reset keeps the current public link", async () => {
  const links = [publicLink("old")];
  assert.deepEqual(await resetLink({ links, createFails: true }), { status: 500, active: ["old"] });
  assert.deepEqual(await resetLink({ links, status: "Deleted" }), { status: 400, active: ["old"] });
  assert.deepEqual(await resetLink({ links, status: "Archive" }), { status: 400, active: ["old"] });
});
