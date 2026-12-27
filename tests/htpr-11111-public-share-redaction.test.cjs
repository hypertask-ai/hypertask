const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const PRIVATE_KEYS = ["email", "uid", "stripe_customer_id", "googleAccount", "ai_custom_instructions", "accountId", "UserSettingId", "mcpTokensRevokedAt", "team"];
const LEAK = "PRIVATE_11111";
const createdAt = new Date("2026-12-01T10:00:00.000Z");
const fullUser = (id, displayName) => ({
  id, displayName, photoURL: `https://files.example.test/${id}.png`, email: `${LEAK}-${id}@example.test`,
  uid: `${LEAK}-uid-${id}`, stripe_customer_id: `${LEAK}-cus-${id}`, accountId: `${LEAK}-account-${id}`,
  UserSettingId: `${LEAK}-setting-${id}`, mcpTokensRevokedAt: createdAt,
});
const attachment = (id) => ({
  id, createdAt, fileType: "image/png", fileSource: `https://files.example.test/file-${id}.png`,
  fileName: `file-${id}.png`, fileSize: "12", chatMessageId: `${LEAK}-chat`, AI_Custom_Instructions_id: 5,
});
const relatedTask = (id, title, projectId = 15) => ({
  id, projectId, ticketNumber: `HOME-${id}`, title, status: "Normal",
  description: `${LEAK} description`, acceptanceCriteria: `${LEAK} criteria`, user: fullUser(id, `Owner ${id}`),
});
const sharedRow = () => ({
  id: "share-1", shareType: "Anyone", projectId: 15, expired: false, expiredAt: null, userId: 7, user: fullUser(7, "Sharer"),
  task: {
    id: 100, uniqueIndex: 9, ticketNumber: "HOME-9", title: "Shared title", section: "Doing", status: "Normal", projectId: 15,
    createdAt, dueDate: null, userId: 7, verifyCommand: `${LEAK} command`, user: fullUser(7, "Task author"),
    project: {
      id: 15, name: "home-board", title: "Home", playbook: { rules: LEAK }, ownerId: 7,
      team: { id: "team-1", stripe_customer_id: LEAK, googleAccount: { email: LEAK } }, ai_custom_instructions: [{ instructions: LEAK }],
    },
    description_: { id: "desc-1", content: "<p>Shared description</p>", creatorId: 7, attachments: [attachment(1)] },
    priority: { priority_index: 1, Priority_Value: "Urgent", addedByUser: fullUser(7, "Task author") },
    estimate: { estimate_index: 3, estimate_value: "M", addedByUser: fullUser(7, "Task author") },
    Task_Summary: [{ id: 1, content: "Shared summary", taskId: 100 }],
    subTasks: [relatedTask(101, "Child one"), relatedTask(102, "Other board child", 99)],
    parentTask: { ...relatedTask(50, "Parent"), subTasks: [relatedTask(51, `${LEAK} sibling`)] },
  },
});
const commentRow = (id, overrides = {}) => ({
  id, text: "<p>Hello</p>", taskId: 100, creatorId: 8, createdAt, activity: null, agentId: null,
  agentDisplayName: null, agent: null, reactions: null, attachments: null, creator: fullUser(8, "Commenter"), ...overrides,
});
const activityRow = (id, type, data, extra = {}) =>
  commentRow(id, { text: "", creator: null, activity: { type, ...extra, data: { fromUserId: 8, ...data } } });
const assignee = (id, displayName) => ({ userId: id, displayName, user: fullUser(id, displayName) });
const person = (id, displayName) => ({ id: null, displayName, photoURL: `https://files.example.test/${id}.png` });

function harness({ share = sharedRow(), comments = [] } = {}) {
  const calls = {};
  const controller = loadModule("src/utils/controllers/tasks/getSharedTask.ts", {
    "@/lib/prisma": {
      default: {
        taskSharing: { findFirst: async (args) => { calls.share = args; return share; } },
        $queryRaw: async (strings) => { calls.sql = strings.join("?"); return comments; },
      },
    },
    "@prisma/client": { Prisma: { sql: () => ({}) } },
  });
  return { ...controller, calls };
}

function keysIn(value, found = new Set()) {
  if (Array.isArray(value)) value.forEach((item) => keysIn(item, found));
  else if (value && typeof value === "object") {
    for (const [k, nested] of Object.entries(value)) { found.add(k); keysIn(nested, found); }
  }
  return found;
}

function assertPublic(payload) {
  const serialized = JSON.stringify(payload);
  const keys = keysIn(JSON.parse(serialized));
  for (const key of PRIVATE_KEYS) assert.equal(keys.has(key), false, `payload carries ${key}`);
  assert.equal(serialized.includes(LEAK), false, "payload carries a private value");
}

test("unprojected rows fail leak check while shared task projection exposes only safe fields", async () => {
  assert.throws(() => assertPublic(sharedRow()), /payload carries/);
  assert.throws(() => assertPublic(commentRow(1)), /payload carries/);
  const { getSharedTaskInfo, calls } = harness();
  const shared = await getSharedTaskInfo("share-1");
  assertPublic(shared);
  assert.equal(calls.share.include, undefined);
  for (const key of [...PRIVATE_KEYS, "include"]) assert.equal(keysIn(calls.share.select).has(key), false);
  assert.deepEqual(calls.share.select.task.select.subTasks.where, { status: { not: "Deleted" } });
  assert.equal("subTasks" in calls.share.select.task.select.parentTask.select, false);
  assert.deepEqual(shared.task.user, person(7, "Task author"));
  assert.deepEqual(shared.task.subTasks, [{ ticketNumber: "HOME-101", title: "Child one", status: "Normal" }]);
  assert.deepEqual(shared.task.parentTask, { ticketNumber: "HOME-50", title: "Parent" });
  assert.equal(await harness({ share: null }).getSharedTaskInfo("missing"), null);
});

test("comments and activities strip private user and agent fields while keeping display values", async () => {
  const actor = fullUser(8, "Mover");
  const { getSharedComments, calls } = harness({
    comments: [
      commentRow(1, { attachments: [attachment(2)], reactions: [{ emoji: "👍", count: 1, unified: "1f44d", users: [fullUser(9, "Reactor")] }] }),
      commentRow(2, { agentId: `${LEAK}-agent`, agent: { id: `${LEAK}-agent`, displayName: `${LEAK} bot`, photoURL: null } }),
      activityRow(3, "TaskMove", { fromUser: actor, fromSection: { sectionId: 1, sectionTitle: "Todo" }, toSection: { sectionId: 2, sectionTitle: "Doing" }, fromAgent: { id: `${LEAK}-agent`, displayName: `${LEAK} bot` } }),
      activityRow(4, "TaskAssigned", { fromUser: assignee(8, "Mover"), toUser: assignee(8, "Mover"), updatedStatus: "Assigned" }),
      activityRow(5, "TaskLabel", { fromUser: actor, toLabel: { id: 1, label: { id: "l", value: "Bug", project: { team: LEAK } } } }, { status: "Created" }),
      activityRow(6, "FutureActivity", { someone: actor, reason: { user: actor } }),
    ],
  });
  const { status, json } = await getSharedComments("100");
  assert.equal(status, 200);
  assertPublic(json);
  assert.doesNotMatch(calls.sql, /to_jsonb\(|JSONB_AGG\(a\.\*\)|\bu\.\*|creator\.\*/i);
  assert.deepEqual(json[0].creator, person(8, "Commenter"));
  assert.deepEqual(json[0].reactions[0].users, [person(9, "Reactor")]);
  assert.equal(json[1].agentDisplayName, "Private agent");
  assert.equal(json[1].agent, null);
  assert.equal(json[2].activity.data.fromUser.displayName, "Mover");
  assert.deepEqual(json[2].activity.data.fromAgent, { displayName: "Private agent", photoURL: null });
  assert.equal(json[3].activity.data.isSelfAssignment, true);
  assert.deepEqual(json[4].activity.data.toLabel, { label: { value: "Bug" } });
  assert.deepEqual(json[5].activity, { type: "FutureActivity", data: {} });
});

test("the share page hands the sharer email to no client component", async () => {
  const shared = await harness().getSharedTaskInfo("share-1");
  for (const shareType of ["Anyone", "Domain"]) {
    const { default: Page } = loadModule("src/app/share/page.tsx", {
      "@/lib/prisma": { default: {} },
      "next/navigation": { redirect: (to) => { throw new Error(to); } },
      "@/lib/auth/serverUser": { getServerCookieUser: async () => null },
      "@/utils/controllers/tasks/getSharedTask": {
        getSharedTaskInfo: async () => ({ ...shared, shareType, user: fullUser(7, "Sharer") }),
        getSharedComments: async () => ({ status: 200, json: [] }),
        isShareLinkLive: () => true, processSharedComments: () => ({}), checkIfBoardMember: async () => 201,
      },
      "@/lib/contexts/TaskDetail/TaskProvider": { TasksProvider: () => null },
      "@/lib/contexts/TaskDetail/FollowersProvider": { FollowersProvider: () => null },
      "./SharedTaskDetailComp": { default: () => null },
      "@/components/PageComponents/TaskDetail/SharedTask/Footer/Footer": { default: () => null },
    });
    const page = await Page({ params: Promise.resolve({}), searchParams: Promise.resolve({ id: "share-1" }) });
    assert.equal(JSON.stringify(page).includes(LEAK), false, `${shareType} share leaks the sharer`);
  }
});
