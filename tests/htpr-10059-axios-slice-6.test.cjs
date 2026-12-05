const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("relations preserve response status, payloads and rejections", async () => {
  const calls = [];
  let response = { status: 200, data: { id: 9 } }, failure;
  const { useTaskRelations } = loadModule("src/hooks/Task Detail/useTaskRelations.ts", {
    "@/lib/constants/APIRouteConstants": { addRelationsToTaskRoute: "/add", removeRelationFromTaskRoute: "/remove" },
    "@/lib/httpClient": { postJsonWithResponse: async (...args) => {
      calls.push(args);
      if (failure) throw failure;
      return response;
    } },
  });
  const api = useTaskRelations();
  assert.equal(await api.removeRelation(9), response);
  assert.deepEqual(calls[0], ["/remove", { relationId: 9 }]);
  await api.addRelations({ relatedTasks: [{ id: 3 }, { id: 4, relationType: "Duplicate" }] }, "BlockedBy");
  assert.deepEqual(calls[1], ["/add", { relations: { relatedTasks: [
    { id: 3, relationType: "BlockedBy" }, { id: 4, relationType: "Duplicate" },
  ] } }]);
  response = { status: 201, data: {} };
  assert.equal(await api.removeRelation(9), undefined);
  failure = new Error("offline");
  await assert.rejects(api.removeRelation(9), error => error === failure);
});

test("quick add validates defaults and preserves server error details", async () => {
  let url, failure, data = { sectionId: "12", section: "Todo", ranking: "a" };
  const api = loadModule("src/lib/myTasks/quickAdd.ts", {
    "@/utils/api/global/apiHelpers/createTaskGloballycontroller": { default: async () => ({ resposne: { newTask: { id: 17 } } }) },
    "@/lib/httpClient": { getJson: async value => { url = value; if (failure) throw failure; return data; } },
  });
  assert.deepEqual(await api.fetchMyTasksQuickAddSectionDefaults(7), { sectionId: 12, sectionTitle: "Todo", ranking: "a" });
  assert.equal(url, "/api/tasks/createGlobally?projectId=7&position=top");
  data = { ...data, sectionId: 0 };
  await assert.rejects(api.fetchMyTasksQuickAddSectionDefaults(7), /Could not load a column/);
  failure = Object.assign(new Error("request failed"), { response: { status: 403, data: { message: "Board unavailable" } }, code: "DENIED" });
  await assert.rejects(api.fetchMyTasksQuickAddSectionDefaults(7), error =>
    error.message === "Board unavailable" && error.status === 403 && error.code === "DENIED");
  failure = Object.assign(new Error("request failed"), { response: { status: 500, data: {} } });
  await assert.rejects(api.fetchMyTasksQuickAddSectionDefaults(7), /Could not load a column/);
});
