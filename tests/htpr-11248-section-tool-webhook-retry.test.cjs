const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const DENIED = { success: false, error: "Project not found or access denied" };

function gate() {
  const started = [];
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const wait = async (name, value) => {
    started.push(name);
    await opened;
    if (value instanceof Error) throw value;
    return value;
  };
  const settle = async (expected) => {
    for (let turn = 0; turn < 100 && started.length < expected; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    return [...started].sort();
  };
  return { open, wait, settle };
}

function sectionHarness({ access = true, section, groups }) {
  const g = gate();
  const deleted = [];
  const readSection = () => g.wait("section", section);
  const { createSectionTool } = loadModule("src/lib/ai/tools/section.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/mcp/sections/services": {
      deleteSection: async (input) => { deleted.push(input); return { success: true, message: "Deleted", movedTaskCount: 0 }; },
    },
    "@/lib/prisma": { default: {
      section: { findFirst: readSection, findMany: readSection },
      task: { groupBy: () => g.wait("tasks", groups) },
    } },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async () => "preview" },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value, assertAccessibleProject: () => g.wait("access", access) },
  });
  const { execute } = createSectionTool({
    user: { id: 42 }, actingAgentId: null, sendStatus() {}, confirmationSessionId: "chat-1", bulkPreviewsIssued: new Set(),
  }).hypertask_section;
  return { ...g, deleted, run: (action) => execute({ action, project_id: 15, section_id: 3 }) };
}

const doing = { id: 3, section_title: "Doing" };
const otherGroup = { sectionId: 4, section: "Done", _count: { _all: 5 } };

test("listing sections starts access, sections and counts together", async () => {
  const h = sectionHarness({ section: [doing, { id: 4, section_title: "Done" }], groups: [otherGroup] });
  const pending = h.run("list");
  const started = await h.settle(3);
  h.open();
  assert.deepEqual(started, ["access", "section", "tasks"]);
  const result = await pending;
  assert.equal(result.success, true);
  assert.deepEqual(result.sections.map(({ id, taskCount }) => [id, taskCount]), [[3, 0], [4, 5]]);
});

test("deleting a section starts access, section and counts together", async () => {
  const h = sectionHarness({ section: doing, groups: [otherGroup] });
  const pending = h.run("delete");
  const started = await h.settle(3);
  h.open();
  assert.deepEqual(started, ["access", "section", "tasks"]);
  assert.equal((await pending).success, true);
  assert.deepEqual(h.deleted, [{ projectId: 15, sectionId: 3, userId: 42 }]);
});

for (const action of ["list", "delete"]) {
  test(`${action} hides read failures without access and surfaces them with access`, async () => {
    for (const access of [false, true]) {
      const h = sectionHarness({ access, section: new Error("section read failed"), groups: [] });
      h.open();
      if (access) await assert.rejects(h.run(action), /section read failed/);
      else assert.deepEqual(await h.run(action), DENIED);
      assert.deepEqual(h.deleted, []);
    }
  });
}

for (const allowed of [true, false]) {
  test(`a repeated webhook retry ${allowed ? "returns the existing delivery" : "is refused without access"}`, async () => {
    const g = gate();
    const checks = [];
    let sourceQuery;
    const source = { event: "task.created", payload: { data: {} }, payloadHash: "hash", subscription: { agentId: "agent-1" } };
    const { retryBoardWebhookDelivery } = loadModule("src/lib/mcp/webhooks/outbox.ts", {
      "@/lib/webhooks/credentialScope": { webhookCredentialAllows: async (...args) => { checks.push(args); return allowed; } },
      "./queue": { queueBoardWebhookDelivery: async () => { throw new Error("unexpected publish"); } },
      "@/lib/prisma": { default: { boardWebhookDelivery: { findFirst: (query) => {
        if (query.where.manualRetryKey) return g.wait("existing", { id: "retry-1" });
        sourceQuery = query;
        return g.wait("source", source);
      } } } },
    });
    const pending = retryBoardWebhookDelivery({ deliveryId: "delivery-1", subscriptionId: "sub-1", idempotencyKey: "key-1" });
    const started = await g.settle(2);
    g.open();
    assert.deepEqual(started, ["existing", "source"]);
    assert.equal(await pending, allowed ? "retry-1" : null);
    assert.equal(sourceQuery.relationLoadStrategy, "join");
    assert.deepEqual(checks, [["agent-1", source.payload, source.subscription]]);
  });
}
