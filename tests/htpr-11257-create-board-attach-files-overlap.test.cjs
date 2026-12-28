const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const failed = new Error("later lookup failed");

function harness({ results = {}, gates = {} } = {}) {
  const events = [];
  const read = (name, value) => async () => {
    events.push(name);
    await gates[name]?.promise;
    const result = name in results ? results[name] : value;
    if (result instanceof Error) throw result;
    return result;
  };
  const stubs = {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: {
      user: { findUnique: read("user", { id: 6, email: "a@example.com", displayName: "Ada", accountId: 1 }) },
      team: { findUnique: read("team", { id: "team-1", googleAccountId: 2 }) },
      member_Team: { findFirst: read("membership", { id: 3 }) },
      comment: { findFirst: read("comment", { id: 9 }) },
      description: { findUnique: read("description", { id: "description-1" }) },
      task: { findUnique: read("url", { uniqueIndex: 5 }) },
      attachment: { create: async ({ data }) => {
        events.push(`attach:${data.commentId ?? data.descriptionId}`);
        return { id: 77, ...data };
      } },
    } },
    "@/lib/planLimits": { isPlanLimitsEnabled: read("plan", false), isPlanLimitReachedError: () => false },
    "@/lib/mcp/boards/validateManifest": { validateBoardManifest: (data) => ({ ok: true, data }) },
    "@/utils/controllers/projects/boardQuota": { isBoardLimitReached: read("quota", false), FREE_BOARD_LIMIT_MESSAGE: "Limit" },
    "@/lib/mcp/boards/createBoardFromManifest": { createBoardFromManifest: async ({ teamId, creation }) => {
      events.push(`create:${teamId}:${creation.agentId}`);
      return { board: { id: 15 }, sections: [], labels: [], tasks: [{ id: 42 }] };
    } },
    "@/lib/storage/verifyTaskAttachmentLinks": {},
    "@/lib/storage/uploadTaskAttachmentToS3": { uploadTaskAttachmentToS3: async () => "stored-file" },
    "@/lib/mcp/attachments/constants": { MCP_ATTACHMENT_MAX_FILES: 10, normalizeMime: (mime) => mime },
    "@/lib/mcp/attachments/safeFetch": {
      McpAttachmentFetchError: class extends Error {},
      safeFetchAttachmentUrl: async () => ({ buffer: Buffer.from("x"), contentType: "text/plain" }),
    },
    "@/lib/mcp/attachments/magicBytes": { bufferMatchesDeclaredMime: () => true },
    "@/lib/mcp/attachments/validateBody": { parseAndValidateAttachmentsBody: ({ comment_id }) => ({
      comment_id, files: [{ kind: "url", filename: "a.txt", contentType: "text/plain" }],
    }) },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: (board, index) => `ticket:${board}/${index}` },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "Ticket id" },
    "@/lib/ai/tools/execution": {
      withToolErrors: (execute) => execute,
      resolveTaskForTool: read("task", { task: { id: 42, projectId: 15 } }),
    },
    "@/lib/ai/tools/helpers": { deriveChatAttachmentFilename: () => "a.txt", sanitizeForJson: (value) => value },
    "@/lib/ai/chatStream/errors": { errorMessage: (error) => error.message },
  };
  const context = { sendStatus: () => {}, user: { id: 6 }, actingAgentId: "agent-1" };
  const run = (file, factory, name) => (input) =>
    loadModule(`src/lib/ai/tools/${file}.ts`, stubs)[factory](context)[name].execute(input);
  const attach = run("attachFiles", "createAttachFilesTool", "hypertask_attach_files");
  return {
    events,
    createBoard: () => run("createBoard", "createCreateBoardTool", "hypertask_create_board")({ team_id: "team-1", manifest: {} }),
    attach: (input) => attach({ ...input, attachments: [{ url: "https://example.com/a.txt" }] }),
  };
}

test("board creation starts all five lookups together and then creates the board", async () => {
  const gate = Promise.withResolvers();
  const names = ["user", "team", "membership", "quota", "plan"];
  const h = harness({ results: { plan: true }, gates: Object.fromEntries(names.map((name) => [name, gate])) });
  const pending = h.createBoard();
  await settle();
  assert.deepEqual([...h.events].sort(), [...names].sort());
  gate.resolve();
  const result = await pending;
  assert.equal(result.success, true);
  assert.equal(result.tasks[0].task_id, 42);
  assert.equal(h.events.at(-1), "create:team-1:agent-1");
});

test("an unauthorized board creation stays Forbidden when quota and plan checks reject", async () => {
  const h = harness({ results: { membership: null, quota: failed, plan: failed } });
  assert.equal((await h.createBoard()).error, "Forbidden");
  assert.equal(h.events.some((name) => name.startsWith("create:")), false);
});

for (const [input, target, id, missing] of [
  [{ comment_id: 9 }, "comment", 9, "Comment not found or does not belong to this task"],
  [{}, "description", "description-1", "Task description not found"],
]) {
  test(`attaching to a ${target} overlaps both waves and reports a missing ${target} first`, async () => {
    const [first, second] = [Promise.withResolvers(), Promise.withResolvers()];
    const h = harness({ gates: { task: first, plan: first, [target]: second, url: second } });
    const pending = h.attach(input);
    await settle();
    assert.deepEqual(h.events, ["task", "plan"]);
    first.resolve();
    await settle();
    assert.deepEqual(h.events, ["task", "plan", target, "url"]);
    second.resolve();
    assert.equal((await pending).url, "ticket:15/5");
    assert.equal(h.events.at(-1), `attach:${id}`);
    const absent = harness({ results: { [target]: null, url: failed } });
    assert.deepEqual(await absent.attach(input), { success: false, error: missing });
  });
}

test("attaching reports the ticket error first when every later lookup rejects", async () => {
  const h = harness({ results: { task: { error: "Ticket missing" }, plan: failed, comment: failed, url: failed } });
  assert.deepEqual(await h.attach({ comment_id: 9 }), { success: false, error: "Ticket missing" });
  assert.deepEqual(h.events, ["task", "plan"]);
});
