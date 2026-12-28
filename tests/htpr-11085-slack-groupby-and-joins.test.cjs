const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const actor = {
  botToken: "test-bot-token",
  installId: "install-a",
  slackTeamId: "T1",
  slackUserId: "U1",
  teamId: "team-a",
  teamAiProviderSettings: {},
  user: { id: 42, email: "person@example.com", displayName: "Person", photoURL: null },
};

const ticket = {
  id: 10,
  projectId: 15,
  uniqueIndex: 10,
  ticketNumber: "TST-10",
  title: "Ticket",
  userId: 42,
  sectionId: 1,
  section: "Todo",
  status: "Normal",
  project: { title: "Web" },
};

function recordingRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return typeof result === "function" ? result(query) : result;
    },
  };
}

function loadActions(prisma) {
  const noop = async () => undefined;
  const { executeSlackAction } = loadModule("src/lib/slack/actions.ts", {
    "@/lib/prisma": {
      default: {
        ...prisma,
        project: {
          findFirst: async () => ({ id: 15, title: "Web", uniqueIdentifier: "TST" }),
          findUnique: async () => ({ ownerId: 42, members: [{ userId: 43 }] }),
          findMany: async () => [{ id: 15 }],
          ...prisma.project,
        },
      },
    },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/constants/constants": { PriorityConstants: [] },
    "@/lib/slack/projectScope": { slackAccessibleProjectWhere: (teamId, userId) => ({ teamId, member: userId }) },
    "@/lib/mcp/tasks/mappers": {
      taskMcpGetInclude: (userId) => ({ viewer: userId }),
      mapTaskToMcpGetResponse: (row) => ({ ...row, boardTitle: row.project.title, totalComments: 0 }),
    },
    "@/lib/mcp/tasks/services": {},
    "@/lib/realtime/server": {
      broadcastBoardChange: noop,
      broadcastInboxChange: noop,
      broadcastTaskChange: noop,
      broadcastTaskComment: noop,
    },
    "@/utils/controllers/tasks/duedateQueue": {},
    "@/utils/controllers/queues/generateSummary": { default: noop },
    "@/utils/controllers/activities/createArchiveActivity": { default: noop },
    "@/utils/controllers/activities/CreatePriorityActivity": { default: noop },
    "@/utils/controllers/activities/createTaskDueDateActivity": { default: noop },
    "@/utils/controllers/assignees/assign": { default: async () => ({ status: 200, json: {} }) },
    "@/utils/controllers/comments/createCommentService": {},
    "@/utils/controllers/followers/createFollowerService": {},
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { default: noop },
    "@/utils/controllers/notifications/broadcastInboxForTask": { broadcastInboxForTask: noop },
    "@/utils/controllers/notifications/getAll": { default: noop },
    "@/utils/controllers/search/document": { turbopufferSearchTaskIds: async () => [10] },
    "@/utils/controllers/tasks/createTaskCore": { createTaskCore: async () => ({ task: ticket }) },
    "@/utils/controllers/tasks/single": {},
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: noop },
    "@/utils/controllers/urls/extractUrlsFromContent": {},
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (value) => value },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
    "@/utils/generateRank": { default: () => "rank" },
  });
  return (action, params = {}) => executeSlackAction(actor, { action, params });
}

function assertJoined(queries, expectedCount = 1) {
  assert.deepEqual(
    queries.map((query) => query.relationLoadStrategy),
    Array(expectedCount).fill("join"),
  );
}

test("section listing counts every section with one grouped query", async () => {
  const pending = [];
  const waitForBoth = (rows) => () =>
    new Promise((resolve) => {
      pending.push(() => resolve(rows));
      if (pending.length === 2) pending.forEach((release) => release());
    });
  const sections = recordingRead(
    waitForBoth([
      { id: 1, section_title: "Todo" },
      { id: 2, section_title: "Empty" },
      { id: 3, section_title: "Done" },
    ]),
  );
  const counts = recordingRead(
    waitForBoth([
      { sectionId: 3, _count: { _all: 7 } },
      { sectionId: 1, _count: { _all: 2 } },
      { sectionId: 99, _count: { _all: 5 } },
    ]),
  );
  const perSection = recordingRead(0);
  const run = loadActions({
    section: { findMany: sections.read },
    task: { groupBy: counts.read, count: perSection.read },
  });

  const blocks = await run("list_sections", { project: "Web" });

  assert.equal(
    blocks[0].text.text,
    "*Sections in Web:*\n• Todo (2 tasks)\n• Empty (0 tasks)\n• Done (7 tasks)",
  );
  assert.equal(sections.queries.length, 1);
  assert.deepEqual(counts.queries, [
    { by: ["sectionId"], where: { projectId: 15, status: "Normal" }, _count: { _all: true } },
  ]);
  assert.equal(perSection.queries.length, 0);
});

test("a board without sections keeps the empty message", async () => {
  const run = loadActions({
    section: { findMany: async () => [] },
    task: { groupBy: async () => [] },
  });

  const blocks = await run("list_sections", { project: "Web" });

  assert.equal(blocks[0].text.text, "*Sections in Web:*\nNo sections found.");
});

for (const [action, params] of [
  ["list_tasks", {}],
  ["search_tasks", { query: "Ticket" }],
]) {
  test(`${action} joins ticket relations`, async () => {
    const { queries, read } = recordingRead([ticket]);
    const run = loadActions({ task: { findMany: read, count: async () => 1 } });

    const blocks = await run(action, params);

    assert.match(JSON.stringify(blocks), /TST-10/);
    assertJoined(queries);
    assert.deepEqual(queries[0].include, { viewer: 42 });
  });
}

test("project listing joins sections and counts", async () => {
  const { queries, read } = recordingRead([
    { title: "Web", section: [{ section_title: "Todo" }], _count: { members: 3, tasks: 4 } },
  ]);
  const run = loadActions({ project: { findMany: read } });

  const blocks = await run("list_projects");

  assert.match(JSON.stringify(blocks), /Web/);
  assertJoined(queries);
});

test("reading a ticket by number joins its relations", async () => {
  const { queries, read } = recordingRead(ticket);
  const run = loadActions({ task: { findFirst: read } });

  const blocks = await run("get_task", { ticket: "TST-10" });

  assert.match(JSON.stringify(blocks), /TST-10/);
  assertJoined(queries);
  assert.deepEqual(queries[0].include, { viewer: 42 });
});

test("the created ticket is read back with joined relations", async () => {
  const { queries, read } = recordingRead(ticket);
  const run = loadActions({
    section: { findFirst: async () => ({ id: 1, section_title: "Todo" }) },
    task: { findFirst: read },
  });

  const blocks = await run("create_task", { title: "Ticket", project: "Web" });

  assert.match(JSON.stringify(blocks), /Task created!/);
  assertJoined(queries);
  assert.equal(queries[0].where.id, 10);
});

test("assigning a mentioned Slack person joins the ticket board and linked user", async () => {
  const tickets = recordingRead(ticket);
  const links = recordingRead({
    user: { id: 43, email: "member@example.com", displayName: "Member", photoURL: null },
  });
  const run = loadActions({
    task: { findFirst: tickets.read },
    slackUserLink: { findUnique: links.read },
  });

  const blocks = await run("assign_user", { ticket: "TST-10", username: "<@U2>" });

  assert.match(JSON.stringify(blocks), /Member/);
  assertJoined(tickets.queries);
  assert.deepEqual(tickets.queries[0].select.project, { select: { title: true } });
  assertJoined(links.queries);
});

test("resolving a Slack person joins the install, team, owner, and concurrent link", async () => {
  const install = recordingRead({
    id: actor.installId,
    encryptedBotToken: "cipher",
    slackTeamId: "T1",
    teamId: actor.teamId,
    team: { aiProviderSettings: {} },
    userLinks: [],
  });
  const team = recordingRead({
    googleAccount: { userId: 6 },
    members: [{ user: { id: 42, email: actor.user.email, emailVerified: true, UserSetting: null } }],
  });
  const owner = recordingRead({ id: 6, email: "owner@example.com", emailVerified: true, UserSetting: null });
  const link = recordingRead({ user: actor.user });
  const { resolveSlackActor } = loadModule("src/lib/slack/userLink.ts", {
    "@/lib/prisma": {
      default: {
        slackInstall: { findUnique: install.read, findFirst: async () => ({ id: actor.installId }) },
        team: { findUnique: team.read },
        user: { findUnique: owner.read },
        slackUserLink: {
          create: async () => {
            throw { code: "P2002" };
          },
          findUnique: link.read,
        },
      },
    },
    "@/lib/crypto/byokCipher": { decryptSecret: () => actor.botToken },
    "@/lib/redis": { getRedis: async () => ({ get: async () => null }) },
    "@/lib/slack/api": {
      callSlackApi: async () => ({
        ok: true,
        user: { is_email_confirmed: true, profile: { email: actor.user.email } },
      }),
    },
  });

  const resolved = await resolveSlackActor("T1", "U1");

  assert.deepEqual(resolved, actor);
  for (const { queries } of [install, team, owner, link]) assertJoined(queries);
});
