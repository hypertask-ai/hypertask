const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const started = [];
  const queries = {};
  const gates = { haiku: deferred(), project: deferred(), instructions: deferred() };
  const gated = (name) => (args) => {
    started.push(name);
    queries[name] = args;
    return gates[name].promise;
  };
  const write = (name) => async (args) => {
    started.push(name);
    queries[name] = args;
    return { id: 3, attachments: [] };
  };
  const handler = loadModule("src/pages/api/ai/project/customInstruction.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/utils/helperFunctions/multiPages": { validateIntegerParam: () => 15 },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/aiModelOptions": {
      getAiModelOptionById: (id) => (id ? { id, source: "test" } : undefined),
      getDefaultAiModelOptionForPlan: () => ({ id: "plan-default", source: "test" }),
      defaultAiModelOption: { id: "default", source: "test" },
    },
    "@/app/api/ai/_lib/byokKeys": { getAiDefaultModelContext: async () => { started.push("context"); return {}; } },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: gated("haiku") },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async () => {} },
    "@/lib/prisma": { default: {
      project: { findFirst: gated("project") },
      aI_Custom_Instructions: { findFirst: gated("instructions"), create: write("create"), update: write("update") },
    } },
  }).default;
  const result = {};
  const res = {
    status(code) { result.statusCode = code; return res; },
    json(body) { result.body = body; return res; },
  };
  const post = (body) => handler({ method: "POST", headers: {}, query: {}, body }, res);
  return { started, queries, gates, result, post };
}

async function runPost({ project, instructions }) {
  const h = harness();
  const pending = h.post({ projectId: 15, customInstruction: "Be brief", modelOptionId: "model-a" });
  await settle();
  assert.deepEqual([...h.started].sort(), ["haiku", "instructions", "project"]);
  h.gates.instructions.resolve(instructions);
  h.gates.haiku.resolve(true);
  await settle();
  assert.equal(h.started.length, 3);
  h.gates.project.resolve(project);
  await pending;
  return h;
}

test("custom instruction POST overlaps its three lookups and joins the created row", async () => {
  const h = await runPost({ project: { id: 15 }, instructions: null });
  assert.equal(h.result.statusCode, 200);
  assert.deepEqual(h.result.body, { id: 3, attachments: [] });
  assert.deepEqual(h.queries.project.where, { id: 15, ownerId: 6 });
  assert.deepEqual(h.queries.instructions.where, { projectId: 15, project: { ownerId: 6 } });
  assert.deepEqual(h.started.slice(3), ["context", "create"]);
  assert.equal(h.queries.create.relationLoadStrategy, "join");
  assert.deepEqual(h.queries.create.include, { attachments: true });
  assert.deepEqual(h.queries.create.data, {
    projectId: 15, customInstruction: "Be brief", source_selected: "test", model_selected: "model-a",
  });
});

test("custom instruction POST overlaps its three lookups and joins the updated row", async () => {
  const h = await runPost({ project: { id: 15 }, instructions: { id: 3 } });
  assert.equal(h.result.statusCode, 200);
  assert.deepEqual(h.started.slice(3), ["context", "update"]);
  assert.equal(h.queries.update.relationLoadStrategy, "join");
  assert.deepEqual(h.queries.update.include, { attachments: true });
  assert.deepEqual(h.queries.update.where, { id: 3 });
  assert.equal(h.queries.update.data.customInstruction, "Be brief");
  assert.equal(h.queries.update.data.model_selected, "model-a");
});

test("custom instruction POST returns 404 without writing when the project is missing", async () => {
  const h = await runPost({ project: null, instructions: { id: 3 } });
  assert.equal(h.result.statusCode, 404);
  assert.deepEqual(h.result.body, { message: "Project not found" });
  assert.equal(h.started.length, 3);
});

test("custom instruction POST starts no lookups without a project id", async () => {
  const h = harness();
  await h.post({ customInstruction: "Be brief" });
  assert.equal(h.result.statusCode, 101);
  assert.deepEqual(h.started, []);
});
