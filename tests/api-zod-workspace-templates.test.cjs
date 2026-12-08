const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const schemas = loadModule("src/lib/api/bodySchemas.ts");
const body = (value) => async () => value;
const brokenJson = async () => { throw new SyntaxError("bad json"); };

function statusUpdateRoute() {
  const seen = [];
  const route = loadModule("src/app/api/reports/status-update/route.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_, run) => run() },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 1 }) },
    "@/utils/controllers/reports/statusUpdate": {
      generateStatusUpdateReport: async (args) => (seen.push(args), { url: "/report/1", headline: "Update" }),
    },
  });
  return { seen, post: (json) => route.POST({ headers: new Headers(), json }) };
}

test("workspace payload schemas accept real payloads and reject overflow", () => {
  assert.equal(schemas.positiveIntIdSchema.parse("15"), 15);
  assert.equal(schemas.positiveIntIdSchema.safeParse(2147483647).success, true);
  for (const id of [2147483648, 4294967296, -1, 0, 15.5, "abc", null, "", true]) assert.equal(schemas.positiveIntIdSchema.safeParse(id).success, false, String(id));
  assert.equal(schemas.sectionAutoAssignSchema.safeParse({ sectionId: 1, autoAssignAgentId: "  " }).success, false);
  assert.deepEqual(schemas.sectionAutoAssignSchema.parse({ sectionId: "3", autoAssignUserId: null, autoAssignAgentId: null }), { sectionId: 3, autoAssignUserId: null, autoAssignAgentId: null });
  assert.equal(schemas.taskTemplateUpdateSchema.safeParse({ templateId: 7, updatedAt: "not-a-date", name: "A", title: "", descriptionHtml: "" }).success, false);
  assert.equal(schemas.connectionRevokeSchema.safeParse({ client_id: "" }).success, false);
});

test("status-update route answers 400 on bad payloads and 200 on a real one", async () => {
  const route = statusUpdateRoute();
  for (const json of [brokenJson, body({ projectId: 2147483648 }), body({ projectId: "board-15" }), body(null)]) assert.equal((await route.post(json)).status, 400);
  assert.deepEqual(route.seen, []);
  const ok = await route.post(body({ projectId: 15, range: "7d" }));
  assert.equal(ok.status, 200);
  assert.deepEqual(route.seen, [{ projectId: 15, userId: 1, actingAgentId: null, teamScope: undefined, range: "7d" }]);
});
