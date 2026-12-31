const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const output = loadModule("src/lib/ai/labelClassifierOutput.ts");
const deferred = () => Promise.withResolvers();
const settle = () => new Promise((resolve) => setImmediate(resolve));
const plain = (value) => JSON.parse(JSON.stringify(value));

const updatedAt = new Date("2026-12-31T12:00:00Z");
const task = {
  id: 7, projectId: 15, title: "Fix invoice", description: "Customer asks", userId: 6, agentId: null,
  updatedAt, description_: null, project: { teamId: "team-1" },
};
const definition = { labelId: "bug", prompt: "Broken" };
const inputHash = output.labelClassificationInputHash({ title: task.title, description: task.description }, definition);

function harness({ findPicked = async () => [], findLabels = async () => [{ id: "bug", ai_prompt: "Broken", value: "Bug" }] } = {}) {
  const calls = [];
  const record = (name, run) => async (args) => {
    calls.push({ name, args });
    return run(args);
  };
  const tx = {
    $queryRaw: async (parts) => parts.join("").includes('FROM "Label"') ? [{ ai_prompt: "Broken" }] : [{ id: task.id }],
    taskLabel: { findMany: async () => [] },
    aiLabelClassification: { upsert: record("classification.upsert", async () => ({ taskId: task.id })) },
  };
  const prisma = {
    user: { findUnique: record("user.findUnique", async () => ({ id: 100, email: "ai@example.com", displayName: "HyperAI", photoURL: null })) },
    task: {
      findFirst: record("task.findFirst", async () => task),
      findMany: record("task.findMany", async () => [task]),
    },
    label: {
      findMany: record("label.findMany", findLabels),
      findUnique: record("label.findUnique", async () => ({ id: "bug", projectId: 15, ai_prompt: "Broken" })),
    },
    taskLabel: { findMany: record("taskLabel.findMany", findPicked) },
    aiLabelClassification: {
      findMany: record("classification.findMany", async () => [{ taskId: task.id, inputHash, matches: false }]),
    },
    $transaction: async (work) => work(tx),
  };
  const classifier = loadModule("src/lib/ai/labelClassifier.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/aiFunding": {},
    "@/app/api/ai/_lib/planAllowancePolicy": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/app/api/ai/_lib/planGate": {},
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/sharedAllowance": {},
    "@/app/api/ai/_lib/allowanceError": {},
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (value) => value },
    "@/lib/ai/batch/batchJobs": {},
    "@/lib/ai/labelClassifierBatch": {},
    "@/lib/ai/labelClassifierOutput": output,
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/realtime/server": {},
    "@/lib/agentWebhooks/outbox": {},
    "@/utils/controllers/activities/createLabelActivity": { default: async () => {} },
    "@vercel/functions": { waitUntil: () => {} },
    ai: {},
  });
  return { classifier, prisma, calls, names: () => calls.map(({ name }) => name), argsOf: (name) => calls.find((call) => call.name === name).args };
}

test("a new task overlaps its label reads and reuses the preloaded definitions", async () => {
  const gates = { picked: deferred(), labels: deferred() };
  const h = harness({ findPicked: () => gates.picked.promise, findLabels: () => gates.labels.promise });
  h.prisma.task.findFirst = async () => { h.calls.push({ name: "task.findFirst" }); return null; };
  const pending = h.classifier.classifyNewTaskAiLabels(7, 15);
  await settle();
  assert.deepEqual(h.names().sort(), ["label.findMany", "taskLabel.findMany"]);
  gates.labels.resolve([{ id: "bug", ai_prompt: "Broken" }]);
  gates.picked.resolve([]);
  await pending;
  assert.equal(h.names().filter((name) => name === "label.findMany").length, 1);
  assert.ok(h.names().includes("task.findFirst"));
  assert.deepEqual(plain(h.argsOf("label.findMany")), {
    where: { projectId: 15, ai_prompt: { not: null } },
    select: { id: true, ai_prompt: true },
  });
});

test("a new task still leaves labels its creator picked alone", async () => {
  const h = harness({ findPicked: async () => [{ labelId: "bug" }] });
  await h.classifier.classifyNewTaskAiLabels(7, 15);
  assert.deepEqual(h.names().sort(), ["label.findMany", "taskLabel.findMany"]);
});

test("the AI actor read selects only the fields label activity uses", async () => {
  const h = harness();
  const actor = await h.classifier.getAiActor();
  assert.equal(actor.displayName, "HyperAI");
  assert.deepEqual(plain(h.argsOf("user.findUnique").select), { id: true, email: true, displayName: true, photoURL: true });
});

test("backfill skips unchanged tasks using only the narrowed classification fields", async () => {
  const h = harness();
  await h.classifier.backfillAiLabel("bug", 6);
  assert.deepEqual(plain(h.argsOf("classification.findMany").select), { taskId: true, inputHash: true, matches: true });
  assert.equal(h.names().includes("user.findUnique"), false);
});

test("a verdict stores its classification and returns only the task id", async () => {
  const h = harness();
  await h.classifier.applyAiLabelVerdict({
    taskId: 7, projectId: 15, definitions: [definition], matchingLabelIds: [],
    actor: { id: 100, displayName: "HyperAI" }, snapshotAt: updatedAt,
    classificationSnapshot: { inputHash, assigned: false },
  });
  const args = plain(h.argsOf("classification.upsert"));
  assert.deepEqual(args.select, { taskId: true });
  assert.deepEqual(args.create, { taskId: 7, labelId: "bug", inputHash, matches: false });
});
