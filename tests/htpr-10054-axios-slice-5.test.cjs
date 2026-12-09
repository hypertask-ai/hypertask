const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("single task query returns the body and preserves request failures", async () => {
  const calls = [];
  const task = { id: 42, title: "Ticket" };
  const failure = new Error("Request failed");
  let reject = false;
  const { useGetSingleTask } = loadModule("src/hooks/MultiPages/Tasks/useGetTask.ts", {
    "@tanstack/react-query": { useQuery: (options) => options },
    "@/lib/httpClient": { getJson: async (url) => {
      calls.push(url);
      if (reject) throw failure;
      return task;
    } },
  });
  const query = useGetSingleTask(42);
  assert.deepEqual(query.queryKey, ["task-", 42]);
  assert.equal(await query.queryFn(), task);
  assert.equal(await useGetSingleTask(null).queryFn(), undefined);
  assert.deepEqual(calls, ["/api/tasks/single?id=42"]);
  reject = true;
  await assert.rejects(query.queryFn(), (error) => error === failure);
});

test("unlinking a parent updates the cache and passes the response body to onSuccess", async () => {
  const calls = [];
  const updates = [];
  const body = { id: 42, parentTaskId: null };
  const response = { data: body, status: 200, headers: new Headers() };
  const { useRemoveParentTask } = loadModule("src/hooks/MultiPages/Tasks/useRemoveSubtask.ts", {
    "@/lib/constants/APIRouteConstants": { removeParentTaskRoute: "/api/tasks/removeParent" },
    "@/lib/httpClient": { postJsonWithResponse: async (...args) => { calls.push(args); return response; } },
    "../useUpdateTaskInBoards": { default: () => ({ updateTaskInCache: (...args) => updates.push(args) }) },
    "react-hot-toast": { default: { promise: async (request, options) => {
      const response = await request;
      assert.equal(options.success(response), "Unlinked");
      return response;
    } } },
  });
  let received;
  const result = await useRemoveParentTask().removeParentTask({ taskId: 42, projectId: 15, sectionId: 3 }, {
    successMessage: "Unlinked", onSuccess: (response) => { received = response; },
  });
  assert.equal(result, response);
  assert.equal(received, body);
  assert.deepEqual(calls, [["/api/tasks/removeParent", { childId: 42 }]]);
  assert.deepEqual(updates, [[{ parentTaskId: undefined, parentTask: undefined }, 42, 15, 3]]);
});
