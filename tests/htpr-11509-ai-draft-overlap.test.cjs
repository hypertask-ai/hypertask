const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const turn = () => new Promise((resolve) => setImmediate(resolve));
const createInput = { action: "create", task_id: 7, draft_type: "comment", text: "Hi" };
const publishInput = { action: "publish", draft_id: 1 };

function harness({ hold, fail = {}, mentionError = null, inlined, existing = null } = {}) {
  const started = [];
  const writes = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const step = (name, value) => async (...args) => {
    started.push(name);
    if (name === hold) await held;
    if (fail[name]) throw new Error(fail[name]);
    return typeof value === "function" ? value(...args) : value;
  };
  const write = (name) => async (input) => { writes.push([name, input]); return { id: 2 }; };
  const { createDraftTool } = loadModule("src/lib/ai/tools/draft.ts", {
    ai: { tool: (definition) => definition },
    "./schemas": { inlineAgentImageFields: () => ({}) },
    "@/lib/prisma": { default: {
      drafts: { findFirst: step("existing", existing), create: write("create"), update: write("update") },
      task: { findUnique: step("task", { userId: 9 }) },
      user: { findUnique: step("user", { id: 42 }) },
    } },
    "@/lib/agents/writingEnforcement": { enforceAgentWriting: step("policy") },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: step("images", (text) => inlined ?? `${text}+images`) },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: step("links", (text) => `${text}+links`) },
    "@/utils/helperFunctions/multiPages/multipages.functions": { extractTipTapContent: () => ({ mentions: ["5"] }) },
    "@/utils/controllers/comments/createCommentService": { createCommentService: write("comment") },
    "@/utils/controllers/urls/extractUrlsFromContent": { persistUrlsForComment: async () => {} },
    "@/lib/realtime/server": { broadcastTaskComment: async () => {} },
    "@/utils/controllers/tasks/single": {},
    "@/lib/ai/chatStream/prompt": { COMMENT_TASK_LINK_RULE: "" },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "Task ID" },
    "@/lib/ai/tools/execution": {
      withToolErrors: (execute) => execute,
      resolveTaskForTool: async () => ({ task: { id: 7, projectId: 15 } }),
    },
    "@/lib/ai/tools/helpers": {
      sanitizeForJson: (value) => value,
      mapDraftToResponse: (draft) => draft,
      userHasProjectAccess: () => true,
      validateMentionUserIds: step("mentions", mentionError),
      findDraftWithAccess: async () => ({
        id: 1, userId: 42, taskId: 7, type: "Comment", content: "Hi",
        task: { projectId: 15, ticketNumber: "TASK-7", project: {} },
      }),
    },
  });
  const { execute } = createDraftTool({ user: { id: 42 }, sendStatus() {} }).hypertask_draft;
  return { execute, release, started, writes };
}

for (const [input, hold, reads, written] of [
  [createInput, "images", ["existing"], "create"],
  [createInput, "links", ["existing"], "create"],
  [publishInput, "policy", ["task", "user"], "comment"],
  [publishInput, "links", ["task", "user"], "comment"],
]) {
  test(`${input.action} starts its reads while ${hold} is still running`, async () => {
    const h = harness({ hold });
    const pending = h.execute(input);
    for (let i = 0; i < 5; i++) await turn();
    const started = [...h.started];
    const writesWhileHeld = h.writes.length;
    h.release();
    assert.equal((await pending).success, true);
    for (const name of [hold, ...reads]) assert.ok(started.includes(name), name);
    assert.equal(writesWhileHeld, 0);
    assert.deepEqual(h.writes.map(([name]) => name), [written]);
    const saved = h.writes[0][1];
    assert.equal(saved.text ?? saved.data.content, "Hi+images+links");
  });
}

test("create replaces the draft that already exists", async () => {
  const h = harness({ existing: { id: 3 } });
  await h.execute(createInput);
  assert.deepEqual(h.writes.map(([name, args]) => [name, args.where.id]), [["update", 3]]);
});

const failedReads = { existing: "read failed", task: "read failed", user: "read failed" };
for (const [input, blocker] of [[createInput, "images"], [createInput, "links"], [publishInput, "policy"], [publishInput, "links"]]) {
  test(`${input.action} reports a ${blocker} failure ahead of failed reads`, async () => {
    const h = harness({ hold: blocker, fail: { ...failedReads, [blocker]: "refused" } });
    const rejected = assert.rejects(h.execute(input), { message: "refused" });
    for (let i = 0; i < 5; i++) await turn();
    h.release();
    await rejected;
    assert.deepEqual(h.writes, []);
  });
}

for (const input of [createInput, publishInput]) {
  test(`${input.action} reports a bad mention first, then a failed read`, async () => {
    const mention = harness({ mentionError: "Not a member", fail: failedReads });
    assert.deepEqual(await mention.execute(input), { success: false, error: "Not a member" });
    const read = harness({ fail: failedReads });
    await assert.rejects(read.execute(input), { message: "read failed" });
    assert.deepEqual([...mention.writes, ...read.writes], []);
  });
}

test("create without a type or text returns before any read", async () => {
  const h = harness();
  assert.equal((await h.execute({ ...createInput, draft_type: undefined })).error, "draft_type is required to create a draft");
  assert.equal((await h.execute({ ...createInput, text: "  " })).error, "text is required to create a draft");
  assert.deepEqual(h.started, []);
  assert.equal((await harness({ inlined: "" }).execute(createInput)).error, "text is required to create a draft");
});
