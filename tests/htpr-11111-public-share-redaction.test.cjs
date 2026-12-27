const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const PRIVATE_KEYS = [
  "email",
  "uid",
  "stripe_customer_id",
  "googleAccount",
  "ai_custom_instructions",
  "accountId",
  "UserSettingId",
  "mcpTokensRevokedAt",
  "team",
];
const LEAK = "PRIVATE_11111";
const createdAt = new Date("2026-12-01T10:00:00.000Z");

const fullUser = (id, displayName) => ({
  id,
  displayName,
  photoURL: `https://files.example.test/${id}.png`,
  email: `${LEAK}-${id}@example.test`,
  uid: `${LEAK}-uid-${id}`,
  stripe_customer_id: `${LEAK}-cus-${id}`,
  accountId: `${LEAK}-account-${id}`,
  UserSettingId: `${LEAK}-setting-${id}`,
  mcpTokensRevokedAt: createdAt,
});

const attachment = (id) => ({
  id,
  createdAt,
  fileType: "image/png",
  fileSource: `https://files.example.test/file-${id}.png`,
  fileName: `file-${id}.png`,
  fileSize: "12",
  chatMessageId: `${LEAK}-chat`,
  AI_Custom_Instructions_id: 5,
});

const relatedTask = (id, title, projectId = 15) => ({
  id,
  projectId,
  ticketNumber: `HOME-${id}`,
  title,
  status: "Normal",
  description: `${LEAK} description of ${title}`,
  acceptanceCriteria: `${LEAK} criteria`,
  user: fullUser(id, `Owner of ${title}`),
});

const sharedRow = () => ({
  id: "share-1",
  shareType: "Anyone",
  projectId: 15,
  expired: false,
  expiredAt: null,
  userId: 7,
  user: fullUser(7, "Sharer"),
  task: {
    id: 100,
    uniqueIndex: 9,
    ticketNumber: "HOME-9",
    title: "Shared title",
    section: "Doing",
    status: "Normal",
    projectId: 15,
    createdAt,
    dueDate: null,
    userId: 7,
    verifyCommand: `${LEAK} command`,
    user: fullUser(7, "Task author"),
    project: {
      id: 15,
      name: "home-board",
      title: "Home",
      playbook: { rules: LEAK },
      ownerId: 7,
      team: { id: "team-1", stripe_customer_id: LEAK, googleAccount: { email: LEAK } },
      ai_custom_instructions: [{ instructions: LEAK }],
    },
    description_: {
      id: "desc-1",
      content: "<p>Shared description</p>",
      creatorId: 7,
      attachments: [attachment(1)],
    },
    priority: { priority_index: 1, Priority_Value: "Urgent", addedByUser: fullUser(7, "Task author") },
    estimate: { estimate_index: 3, estimate_value: "M", addedByUser: fullUser(7, "Task author") },
    Task_Summary: [{ id: 1, content: "Shared summary", taskId: 100 }],
    subTasks: [relatedTask(101, "Child one"), relatedTask(102, "Other board child", 99)],
    parentTask: { ...relatedTask(50, "Parent"), subTasks: [relatedTask(51, `${LEAK} sibling`)] },
  },
});

const commentRow = (id, overrides = {}) => ({
  id,
  text: "<p>Hello</p>",
  taskId: 100,
  creatorId: 8,
  createdAt,
  activity: null,
  agentId: null,
  agentDisplayName: null,
  agent: null,
  reactions: null,
  attachments: null,
  creator: fullUser(8, "Commenter"),
  ...overrides,
});

const activityRow = (id, type, data, extra = {}) =>
  commentRow(id, { text: "", creator: null, activity: { type, ...extra, data: { fromUserId: 8, ...data } } });

const assignee = (id, displayName) => ({ userId: id, displayName, user: fullUser(id, displayName) });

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
    for (const [key, nested] of Object.entries(value)) {
      found.add(key);
      keysIn(nested, found);
    }
  }
  return found;
}

function assertPublic(payload) {
  const serialized = JSON.stringify(payload);
  const keys = keysIn(JSON.parse(serialized));
  for (const key of PRIVATE_KEYS) assert.equal(keys.has(key), false, `payload carries ${key}`);
  assert.equal(serialized.includes(LEAK), false, "payload carries a private value");
}

const person = (id, displayName) => ({
  id: null,
  displayName,
  photoURL: `https://files.example.test/${id}.png`,
});

test("the leak check rejects the unprojected rows", () => {
  assert.throws(() => assertPublic(sharedRow()), /payload carries/);
  assert.throws(() => assertPublic(commentRow(1)), /payload carries/);
});

test("a shared task carries what the page shows and nothing private", async () => {
  const { getSharedTaskInfo } = harness();
  const shared = await getSharedTaskInfo("share-1");
  assertPublic(shared);
  assert.deepEqual(shared, {
    id: "share-1",
    shareType: "Anyone",
    projectId: 15,
    expired: false,
    expiredAt: null,
    task: {
      id: 100,
      uniqueIndex: 9,
      ticketNumber: "HOME-9",
      title: "Shared title",
      section: "Doing",
      status: "Normal",
      projectId: 15,
      createdAt,
      dueDate: null,
      project: { id: 15, name: "home-board", title: "Home" },
      user: person(7, "Task author"),
      description_: {
        id: "desc-1",
        content: "<p>Shared description</p>",
        attachments: [{
          id: 1,
          createdAt,
          fileType: "image/png",
          fileSource: "https://files.example.test/file-1.png",
          fileName: "file-1.png",
          fileSize: "12",
        }],
      },
      priority: { priority_index: 1, Priority_Value: "Urgent" },
      estimate: { estimate_index: 3, estimate_value: "M" },
      Task_Summary: [{ content: "Shared summary" }],
      subTasks: [{ ticketNumber: "HOME-101", title: "Child one", status: "Normal" }],
      parentTask: { ticketNumber: "HOME-50", title: "Parent" },
    },
  });
});

test("the share query selects no private column and skips deleted sub-tasks", async () => {
  const { getSharedTaskInfo, calls } = harness();
  await getSharedTaskInfo("share-1");
  assert.equal(calls.share.include, undefined);
  const keys = keysIn(calls.share.select);
  for (const key of [...PRIVATE_KEYS, "include"]) assert.equal(keys.has(key), false, `query selects ${key}`);
  assert.deepEqual(calls.share.select.task.select.subTasks.where, { status: { not: "Deleted" } });
  assert.equal("subTasks" in calls.share.select.task.select.parentTask.select, false);
});

test("a missing share stays null", async () => {
  const { getSharedTaskInfo } = harness({ share: null });
  assert.equal(await getSharedTaskInfo("missing"), null);
});

test("comments expose only the names and avatars of authors and reactors", async () => {
  const { getSharedComments, calls } = harness({
    comments: [
      commentRow(1, {
        attachments: [attachment(2)],
        reactions: [{ emoji: "👍", count: 1, unified: "1f44d", users: [fullUser(9, "Reactor")] }],
      }),
      commentRow(2, {
        agentId: `${LEAK}-agent`,
        agent: { id: `${LEAK}-agent`, displayName: `${LEAK} bot`, photoURL: null },
      }),
    ],
  });
  const { status, json } = await getSharedComments("100");
  assert.equal(status, 200);
  assertPublic(json);
  assert.equal(json[0].text, "<p>Hello</p>");
  assert.deepEqual(json[0].creator, person(8, "Commenter"));
  assert.deepEqual(json[0].reactions, [
    { emoji: "👍", count: 1, unified: "1f44d", users: [person(9, "Reactor")] },
  ]);
  assert.equal(json[0].attachments[0].fileName, "file-2.png");
  assert.equal(json[1].agentDisplayName, "Private agent");
  assert.equal(json[1].agent, null);
  assert.deepEqual(json[1].creator, { id: null, displayName: null, photoURL: null });
  assert.doesNotMatch(calls.sql, /to_jsonb\(|JSONB_AGG\(a\.\*\)|\bu\.\*|creator\.\*/i);
});

test("every stored activity keeps its visible line without private user fields", async () => {
  const actor = fullUser(8, "Mover");
  const level = (index, key, value) => ({ priority_index: index, Priority_Value: value, [key]: { priority_index: index, addedByUser: actor } });
  const { getSharedComments } = harness({
    comments: [
      activityRow(1, "TaskMove", {
        fromUser: actor,
        fromSection: { sectionId: 1, sectionTitle: "Todo" },
        toSection: { sectionId: 2, sectionTitle: "Doing" },
        currentSection: { sectionId: 1, sectionTitle: "Todo" },
        statusFlipCount: 2,
      }),
      activityRow(2, "TaskAssigned", { fromUser: assignee(8, "Mover"), toUser: assignee(9, "Helper"), updatedStatus: "Assigned" }),
      activityRow(3, "TaskAssigned", { fromUser: assignee(8, "Mover"), toUser: assignee(8, "Mover"), updatedStatus: "Assigned" }),
      activityRow(4, "TaskPriority", { fromUser: actor, fromPriority: {}, toPriority: level(1, "priority", "Urgent") }),
      activityRow(5, "TaskPriority", { fromUser: actor, fromPriority: level(1, "priority", "Urgent"), toPriority: level(2, "priority", "High") }),
      activityRow(6, "TaskEstimate", { fromUser: actor, fromEstimate: {}, toEstimate: { estimate_index: 3, estimate_value: "M", estimate: { addedByUser: actor } } }),
      activityRow(7, "TaskLabel", { fromUser: actor, toLabel: { id: 1, label: { id: "l", value: "Bug", project: { team: LEAK } } } }, { status: "Created" }),
      activityRow(8, "TaskArchive", { fromUser: actor, newStatus: "Archive" }),
      activityRow(9, "TaskDueDate", { fromUser: actor, toDueDate: "2026-12-24T00:00:00.000Z" }),
      activityRow(10, "TaskDescriptionUpdate", { fromUser: actor }),
      activityRow(11, "TaskWaitingOn", { fromUser: actor, waitingOnDisplayName: "Helper" }),
      activityRow(12, "TaskPullRequest", { fromUser: actor, action: "linked", pullRequest: { url: "https://github.com/o/r/pull/1", number: 1, displayState: "open" } }),
      activityRow(13, "AiFeedbackLog", { text: "Feedback", reporter: actor }),
      activityRow(14, "FutureActivity", { someone: actor, reason: { user: actor } }),
      activityRow(15, "TaskMove", { fromUser: actor, fromAgent: { id: `${LEAK}-agent`, userId: 8, displayName: `${LEAK} bot`, photoURL: LEAK } }),
    ],
  });
  const { status, json } = await getSharedComments("100");
  assert.equal(status, 200);
  assertPublic(json);
  const data = json.map((comment) => comment.activity.data);
  assert.equal(data[0].fromUser.displayName, "Mover");
  assert.equal(data[0].fromUser.photoURL, "https://files.example.test/8.png");
  assert.deepEqual(
    [data[0].fromSection, data[0].toSection, data[0].currentSection, data[0].statusFlipCount],
    [{ sectionTitle: "Todo" }, { sectionTitle: "Doing" }, { sectionTitle: "Todo" }, 2],
  );
  assert.equal(data[1].toUser.displayName, "Helper");
  assert.equal(data[1].toUser.user.photoURL, "https://files.example.test/9.png");
  assert.equal(data[1].isSelfAssignment, false);
  assert.equal(data[2].isSelfAssignment, true);
  assert.equal(data[3].fromPriority.priority, undefined);
  assert.equal(data[3].toPriority.priority_index, 1);
  assert.deepEqual(data[4].fromPriority.priority, { priority_index: 1 });
  assert.equal(data[5].fromEstimate.estimate, undefined);
  assert.equal(data[5].toEstimate.estimate_index, 3);
  assert.deepEqual(data[6].toLabel, { label: { value: "Bug" } });
  assert.equal(json[6].activity.status, "Created");
  assert.equal(data[7].newStatus, "Archive");
  assert.equal(data[8].toDueDate, "2026-12-24T00:00:00.000Z");
  assert.equal(data[9].fromUser.displayName, "Mover");
  assert.equal(data[10].waitingOnDisplayName, "Helper");
  assert.deepEqual(data[11].pullRequest, { url: "https://github.com/o/r/pull/1", number: 1, displayState: "open" });
  assert.equal(data[12].text, "Feedback");
  assert.deepEqual(json[13].activity, { type: "FutureActivity", data: {} });
  assert.deepEqual(data[14].fromAgent, { displayName: "Private agent", photoURL: null });
});

test("the share page hands the sharer's email to no client component", async () => {
  const Footer = () => null;
  const shared = await harness().getSharedTaskInfo("share-1");
  for (const shareType of ["Anyone", "Domain"]) {
    const { default: Page } = loadModule("src/app/share/page.tsx", {
      "@/lib/prisma": { default: {} },
      "next/navigation": { redirect: (to) => { throw new Error(to); } },
      "@/lib/auth/serverUser": { getServerCookieUser: async () => null },
      "@/utils/controllers/tasks/getSharedTask": {
        getSharedTaskInfo: async () => ({ ...shared, shareType, user: fullUser(7, "Sharer") }),
        getSharedComments: async () => ({ status: 200, json: [] }),
        isShareLinkLive: () => true,
        processSharedComments: () => ({}),
        checkIfBoardMember: async () => 201,
      },
      "@/lib/contexts/TaskDetail/TaskProvider": { TasksProvider: () => null },
      "@/lib/contexts/TaskDetail/FollowersProvider": { FollowersProvider: () => null },
      "./SharedTaskDetailComp": { default: () => null },
      "@/components/PageComponents/TaskDetail/SharedTask/Footer/Footer": { default: Footer },
    });
    const page = await Page({ params: Promise.resolve({}), searchParams: Promise.resolve({ id: "share-1" }) });
    assert.equal(JSON.stringify(page).includes(LEAK), false, `${shareType} share leaks the sharer`);
  }
});
