const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => Promise.withResolvers();
const settle = () => new Promise((resolve) => setImmediate(resolve));
const updatedAt = new Date("2026-12-01T12:00:00Z");
const task = {
  id: 7, projectId: 15, title: "Fix invoice", description: "Customer asks", userId: 6, agentId: null,
  updatedAt, description_: null, project: { teamId: "team-1" },
};
const definitions = [{ labelId: "bug", prompt: "Broken" }, { labelId: "design", prompt: "Design" }, { labelId: "billing", prompt: "Billing" }];
const definitionRows = [["bug", "Broken", "Bug"], ["design", "Design", "Design"], ["billing", "Billing", "Billing"]]
  .map(([id, ai_prompt, value]) => ({ id, ai_prompt, value }));

function harness({ assigned = [], findTask = async () => task, findActor = async () => ({ id: 100 }), holds, allowance } = {}) {
  const events = [];
  const webhooks = [];
  const batches = [];
  const labels = new Map(assigned);
  const row = (labelId) => ({ taskId: 7, labelId, label: { id: labelId, value: labels.get(labelId) } });
  const tx = {
    $queryRaw: async () => [{ id: 7 }],
    taskLabel: {
      findMany: async ({ where }) => { events.push("read"); return [...labels.keys()].filter((id) => !where.labelId || where.labelId.in.includes(id)).map(row); },
      upsert: async ({ create }) => { events.push(`add:${create.labelId}`); labels.set(create.labelId, create.labelId); return row(create.labelId); },
      deleteMany: async ({ where }) => { events.push(`remove:${where.labelId}`); labels.delete(where.labelId); },
    },
  };
  const started = (name, run) => (...args) => { events.push(name); return run(...args); };
  const prisma = {
    task: { findFirst: started("task", findTask), findMany: async () => [task] },
    label: { findMany: async () => definitionRows, findUnique: async () => ({ id: "bug", projectId: 15, ai_prompt: "Broken" }) },
    user: { findUnique: started("actor", findActor) },
    aiLabelClassification: { findMany: async () => [] },
    taskLabel: { findMany: async () => [] },
    $transaction: async (work) => work(tx),
  };
  const classifier = loadModule("src/lib/ai/labelClassifier.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/aiFunding": { fundedBatchAllowed: async () => true },
    "@/app/api/ai/_lib/planAllowancePolicy": { remainingSpendPathEnabled: started("holds", holds), teamPlanAllowanceEnabled: started("allowance", allowance) },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayApiKey: async () => "key" },
    "@/app/api/ai/_lib/planGate": { batchBackgroundAiEnabled: async () => true },
    "@/app/api/ai/_lib/modelProvider": { gatewayFundingSourceForApiKey: () => "shared" },
    "@/app/api/ai/_lib/sharedAllowance": { gatewayCatalogModelSlug: (model) => model },
    "@/app/api/ai/_lib/allowanceError": {},
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (value) => value },
    "@/lib/ai/batch/batchJobs": { batchEligibleFunding: (...args) => { batches.push(args); return true; }, batchEligibleModel: () => true },
    "@/lib/ai/labelClassifierBatch": { submitSmartLabelBatch: async ({ teamId }) => { batches.push(teamId); } },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskUpdatedWebhook: async (_, { changes }) => { webhooks.push(changes.labels); return []; }, publishAgentWebhookDeliveries: async () => {} },
    "@/utils/controllers/activities/createLabelActivity": { default: async () => {} },
    "@vercel/functions": { waitUntil: () => {} },
    ai: {},
  });
  return { classifier, events, webhooks, batches };
}

test("a verdict reads labels once before writing and leaves other labels alone", async () => {
  const h = harness({ assigned: [["error", "Error Log"], ["design", "Design"]] });
  await h.classifier.applyAiLabelVerdict({
    taskId: 7, projectId: 15, definitions, matchingLabelIds: ["bug", "billing"], actor: { id: 100, displayName: "HyperAI" }, snapshotAt: updatedAt,
  });
  assert.deepEqual(h.events, ["task", "read", "add:billing", "remove:design", "read"]);
  assert.deepEqual(h.webhooks[0].from.map(({ id }) => id), ["error", "design"]);
  assert.deepEqual(h.webhooks[0].to.map(({ id }) => id), ["error", "billing"]);
});

for (const [name, run] of [
  ["instant", (classifier) => classifier.classifyLabelItemInstantly(7, 15, definitions)],
  ["automatic", (classifier) => classifier.classifyTaskAiLabels(7, 15)],
]) {
  test(`${name} classification overlaps lookups and checks the task before the actor`, async () => {
    const gate = deferred();
    const findActor = async () => { throw new Error("actor failed"); };
    const h = harness({ findTask: () => gate.promise, findActor });
    const pending = run(h.classifier);
    await settle();
    assert.deepEqual(h.events, ["task", "actor"]);
    gate.resolve(null);
    assert.equal(await pending, undefined);
    await assert.rejects(run(harness({ findActor }).classifier), /actor failed/);
    await assert.rejects(run(harness({ findActor, findTask: async () => { throw new Error("task failed"); } }).classifier), /task failed/);
  });
}

test("an agent-created task is skipped without reading the actor", async () => {
  const h = harness({ findTask: async () => ({ ...task, agentId: "agent-1" }), findActor: async () => { throw new Error("actor failed"); } });
  assert.equal(await h.classifier.classifyTaskAiLabels(7, 15, new Set(), { skipAgentCreated: true }), undefined);
  assert.deepEqual(h.events, ["task"]);
});

test("a backfill batch overlaps policy lookups and treats a failed hold check as off", async (t) => {
  t.mock.method(console, "warn", () => {});
  const gates = { holds: deferred(), allowance: deferred() };
  const h = harness({ holds: () => gates.holds.promise, allowance: () => gates.allowance.promise });
  const pending = h.classifier.backfillAiLabel("bug", 6);
  await settle();
  assert.deepEqual(h.events, ["holds", "allowance"]);
  gates.holds.reject(new Error("holds failed"));
  gates.allowance.resolve(true);
  await pending;
  assert.deepEqual(h.batches, [["shared", true, false], "team-1"]);
});
