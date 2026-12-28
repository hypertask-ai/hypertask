const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = async () => {};

function loadSubtaskTree(rows) {
  const loads = [];
  const childrenOf = (id) => rows.filter((row) => row.parentTaskId === id);
  const { getTaskWithNestedSubtasks } = loadModule("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@/lib/prisma": {
      default: {
        task: {
          findUnique: async ({ where }) => {
            loads.push(where.id);
            const row = rows.find(({ id }) => id === where.id);
            if (!row || row.status === "Deleted") return null;
            return {
              ...row,
              subTasks: childrenOf(row.id).map((child) => ({
                ...child,
                subTasks: childrenOf(child.id).map((grandchild) => ({ ...grandchild })),
              })),
            };
          },
        },
      },
    },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 1 },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: noop, scheduleDueDateJob: noop },
    "@/utils/controllers/tasks/single": { TASK_IDENTITY_CONFLICT_CODE: "conflict", updateTaskSingle: noop },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: noop },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "../turbopuffer/turbopufferHelper": { upsertPageToTurbopuffer: noop },
  });
  return { getTaskWithNestedSubtasks, loads };
}

const row = (id, parentTaskId, status = "Normal") => ({ id, parentTaskId, status, title: `Task ${id}` });

test("a parent whose subtasks are all leaves loads with one query", async () => {
  const { getTaskWithNestedSubtasks, loads } = loadSubtaskTree([row(1, null), row(2, 1), row(3, 1, "Archive")]);
  const visited = new Set();
  const task = await getTaskWithNestedSubtasks(1, visited);
  assert.deepEqual(loads, [1]);
  assert.deepEqual(task, {
    ...row(1, null),
    subTasks: [{ ...row(2, 1), subTasks: [] }, { ...row(3, 1, "Archive"), subTasks: [] }],
  });
  assert.deepEqual([...visited], [1, 2, 3]);
});

test("only subtasks with their own subtasks are loaded again", async () => {
  const { getTaskWithNestedSubtasks, loads } = loadSubtaskTree([row(1, null), row(2, 1), row(3, 1), row(4, 3), row(5, 4)]);
  const task = await getTaskWithNestedSubtasks(1);
  assert.deepEqual(loads, [1, 3, 4]);
  assert.deepEqual(task.subTasks.map(({ id }) => id), [2, 3]);
  assert.deepEqual(task.subTasks[1].subTasks[0].subTasks, [{ ...row(5, 4), subTasks: [] }]);
});

test("trashed subtasks stay out of the tree", async () => {
  const { getTaskWithNestedSubtasks, loads } = loadSubtaskTree([
    row(1, null), row(2, 1, "Deleted"), row(3, 1), row(4, 1, "Deleted"), row(5, 4),
  ]);
  const task = await getTaskWithNestedSubtasks(1);
  assert.deepEqual(task.subTasks.map(({ id }) => id), [3]);
  assert.deepEqual(loads, [1, 4]);
});

test("a parent cycle and an already visited leaf are both skipped", async () => {
  const cycle = loadSubtaskTree([row(1, 3), row(2, 1), row(3, 2)]);
  const looped = await cycle.getTaskWithNestedSubtasks(1);
  assert.deepEqual(cycle.loads, [1, 2, 3]);
  assert.deepEqual(looped.subTasks[0].subTasks[0].subTasks, []);

  const leaves = loadSubtaskTree([row(1, null), row(2, 1), row(3, 1)]);
  const task = await leaves.getTaskWithNestedSubtasks(1, new Set([2]));
  assert.deepEqual(task.subTasks.map(({ id }) => id), [3]);
});

async function addMessage(attachments) {
  const creates = [];
  const prisma = {
    chatSession: {
      findFirst: async () => ({ id: "session-1", agentId: "agent-1" }),
      update: noop,
    },
    chatMessage: {
      create: async (args) => {
        creates.push(args);
        const { attachments: nested, ...data } = args.data;
        const message = { id: "message-1", ...data };
        return args.include?.attachments ? { ...message, attachments: nested?.create ?? [] } : message;
      },
    },
    $queryRaw: async () => [],
    $transaction: async (run) => run(prisma),
  };
  const { POST } = loadModule("src/app/api/ai-chat/add-message/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/prisma": { default: prisma },
    "@/lib/agents/chatContentScope": { chatAudienceWhere: () => ({}) },
    "@/lib/agents/chatAccess": { loadSidebarChatRequest: async () => ({ ok: true }) },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 6, user: { id: 6 } }) },
    "@/lib/aiChat/queuedMessageOrder": { resolveQueuedMessageCreatedAt: async () => undefined },
    "@/lib/storage/uploadTaskAttachmentToS3": {
      getHypertasksObjectSize: async () => 5,
      resolveOwnAiChatAttachmentKey: () => "own-key",
      uploadAiChatAttachmentToS3: async () => assert.fail("a hosted file is not uploaded again"),
    },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: async (content) => content },
  });
  const response = await POST(new Request("https://app.hypertask.ai/api/ai-chat/add-message", {
    method: "POST",
    body: JSON.stringify({ sessionId: "session-1", message: { role: "human", content: "Hello", attachments } }),
  }));
  assert.equal(response.status, 200);
  return { creates, message: (await response.json()).message };
}

for (const [label, attachments] of [["no", undefined], ["an empty list of", []], ["only sourceless", [{ fileName: "a.txt" }]]]) {
  test(`a chat message with ${label} attachments skips the attachment read`, async () => {
    const { creates, message } = await addMessage(attachments);
    assert.equal(creates.length, 1);
    assert.equal("include" in creates[0], false);
    assert.deepEqual(message, {
      id: "message-1", sessionId: "session-1", content: "Hello", role: "human",
      isDelivered: true, authorUserId: 6, authorAgentId: null, attachments: [],
    });
  });
}

test("a chat message with attachments returns the saved attachments", async () => {
  const { creates, message } = await addMessage([{ fileName: "a.txt", mimeType: "text/plain", url: "https://files.example/a.txt" }]);
  assert.deepEqual(creates[0].include, { attachments: true });
  assert.deepEqual(message.attachments, [
    { fileType: "text/plain", fileSource: "https://files.example/a.txt", fileName: "a.txt", fileSize: "5" },
  ]);
});

async function sendSlackMessage(text) {
  let active = 0;
  const seen = { maxActive: 0, threadReads: 0, taskReads: [], upserts: [] };
  const overlap = async (result) => {
    active += 1;
    seen.maxActive = Math.max(seen.maxActive, active);
    await new Promise((resolve) => setImmediate(resolve));
    active -= 1;
    return result;
  };
  const { POST } = loadModule("src/app/api/slack/events/route.ts", {
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/prisma": {
      default: {
        slackInstall: { findUnique: async () => ({ id: "install-1", teamId: "team-1" }) },
        slackWatchedThread: {
          findUnique: async () => { seen.threadReads += 1; return overlap(null); },
          upsert: async (args) => { seen.upserts.push(args); return null; },
        },
        task: {
          findMany: async (args) => {
            seen.taskReads.push(args);
            return overlap([{ id: 10, project: { teamId: "team-1" } }, { id: 11, project: { teamId: "team-2" } }]);
          },
        },
      },
    },
    "@/lib/slack/signature": { verifySlackSignature: () => true },
    "@/lib/slack/rateLimit": { claimSlackActionCapacity: async () => true },
    "@/lib/slack/assistant": { saveSlackAssistantContext: noop },
    "@/lib/slack/uninstall": { deleteSlackInstallForRevocation: noop },
    "@/lib/slack/taskCreateIntent": { claimSlackEventOnce: async () => true, hasSlackCreateTaskIntent: () => false },
  });
  const response = await POST(new Request("https://app.hypertask.ai/api/slack/events", {
    method: "POST",
    body: JSON.stringify({
      type: "event_callback", event_id: "Ev1", team_id: "T1",
      event: { type: "message", channel_type: "channel", channel: "C1", user: "U1", ts: "1.0", text },
    }),
  }));
  assert.equal(response.status, 200);
  return seen;
}

test("a Slack message naming a ticket reads the thread and the ticket together", async () => {
  const seen = await sendSlackMessage("See HTPR-10");
  assert.equal(seen.maxActive, 2);
  assert.equal(seen.threadReads, 1);
  assert.equal(seen.taskReads.length, 1);
  assert.deepEqual(seen.taskReads[0].where, {
    OR: [{ ticketNumber: { in: ["HTPR-10"] } }], status: { not: "Deleted" }, project: { teamId: "team-1" },
  });
  assert.deepEqual(seen.upserts[0].create.matchedTaskIds, [10]);
});

test("a Slack message without a ticket only reads the thread", async () => {
  const seen = await sendSlackMessage("Good morning");
  assert.equal(seen.threadReads, 1);
  assert.equal(seen.taskReads.length, 0);
  assert.equal(seen.upserts.length, 0);
});
