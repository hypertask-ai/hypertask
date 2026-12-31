const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = {
  "known-model": { id: "known-model", source: "known-source" },
  "plan-default": { id: "plan-default", source: "default-source" },
};
const defaultContext = { plan: "Pro", hasByok: true, haikuDefaultEnabled: true };

function setup({ existing = null, haiku55Enabled = true } = {}) {
  const calls = { context: [], planDefault: [], find: [], create: [], update: [], errors: [] };
  const write = (name) => async (args) => {
    calls[name].push(args);
    return { id: 43, ...args.data, attachments: [{ id: 5 }] };
  };
  const handler = loadModule("src/pages/api/ai/project/customInstruction.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/utils/helperFunctions/multiPages": { validateIntegerParam: () => 15 },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
    "@/lib/aiModelOptions": {
      getAiModelOptionById: (id) => options[id],
      getDefaultAiModelOptionForPlan: (...args) => {
        calls.planDefault.push(args);
        return options["plan-default"];
      },
      defaultAiModelOption: { id: "static-default", source: "static-source" },
    },
    "@/app/api/ai/_lib/byokKeys": {
      getAiDefaultModelContext: async (...args) => {
        calls.context.push(args);
        return defaultContext;
      },
    },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => haiku55Enabled },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async ({ error }) => { calls.errors.push(error); } },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      aI_Custom_Instructions: {
        findFirst: async (args) => { calls.find.push(args); return existing; },
        create: write("create"),
        update: write("update"),
      },
    } },
  }).default;
  const post = async (body) => {
    const result = {};
    const res = {
      status(code) { result.statusCode = code; return res; },
      json(value) { result.body = value; return res; },
    };
    await handler({ method: "POST", headers: {}, body: { projectId: 15, customInstruction: "Be brief", ...body } }, res);
    assert.deepEqual(calls.errors, []);
    assert.equal(result.statusCode, 200);
    return result.body;
  };
  return { calls, post };
}

test("saving text without a model skips the model context and keeps the saved model", async () => {
  const { calls, post } = setup({ existing: { id: 43 } });
  const body = await post({});
  assert.deepEqual(calls.context, []);
  assert.deepEqual(calls.find[0].select, { id: true });
  assert.equal(calls.create.length, 0);
  assert.equal(calls.update[0].relationLoadStrategy, "join");
  assert.deepEqual(calls.update[0].where, { id: 43 });
  assert.equal("model_selected" in calls.update[0].data, false);
  assert.equal("source_selected" in calls.update[0].data, false);
  assert.deepEqual(body.attachments, [{ id: 5 }]);
});

for (const selection of [{ modelOptionId: "known-model" }, { modelOptionId: "retired", modelSelected: "known-model" }]) {
  test(`a known model skips the model context: ${JSON.stringify(selection)}`, async () => {
    const { calls, post } = setup();
    const body = await post(selection);
    assert.deepEqual(calls.context, []);
    assert.equal(calls.update.length, 0);
    assert.equal(calls.create[0].relationLoadStrategy, "join");
    assert.equal(body.model_selected, "known-model");
    assert.equal(body.source_selected, "known-source");
  });
}

test("an unknown model loads the model context once and saves the plan default", async () => {
  const { calls, post } = setup();
  const body = await post({ modelOptionId: "retired" });
  assert.deepEqual(calls.context, [[{ projectId: 15, userId: 6 }, true]]);
  assert.deepEqual(calls.planDefault, [["Pro", true, true, true, defaultContext]]);
  assert.equal(body.model_selected, "plan-default");
});

test("an unknown model without Haiku 5.5 saves the static default", async () => {
  const { calls, post } = setup({ haiku55Enabled: false });
  assert.equal((await post({ modelOptionId: "retired" })).model_selected, "static-default");
  assert.deepEqual(calls.context, []);
});
