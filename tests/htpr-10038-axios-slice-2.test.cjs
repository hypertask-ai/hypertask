const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const helpers = "src/utils/api/global/apiHelpers/";
const quiet = { log() {}, error() {}, warn() {} };

function load(file, fetch, stubs = {}) {
  return loadModule(file, stubs, { globals: { fetch, console: quiet } });
}

function baseStubs() {
  return {
    "@/lib/appShellBootstrap/client": { consumeEarlyAppShellBootstrapSlice: async () => undefined },
    "@/utils/api/global/apiHelpers/favoritesResponse": { selectFavorites: data => ({ selected: data }) },
    "./getTaskDetailMeta": { hasSessionCookie: () => false },
    "@/lib/errors/userError": { notifyError() {} },
  };
}

const rows = [
  ["getAllFavorites.ts", "getAllFavorites", [12], "GET", "/api/favorites/getFavorites", undefined],
  ["getAllManageColumnsAPI.ts", "getAllManageColumnsAPI", [3, 9], "POST", "/api/section/getProjectSections", { userId: 9, projectId: 3 }],
  ["getAllProjectLabels.ts", "getAllProjectLabels", [3], "GET", "/api/labels/getByProject?projectId=3"],
  ["getAllProjectsMinimal.ts", "getAllProjectsMinimal", [], "GET", "/api/projects/getAllMinimal?mode=undefined"],
  ["getAllProjectsMinimal.ts", "getAllTeamMembers", ["team-1"], "GET", "/api/members/getAllTeamMembers?teamId=team-1"],
  ["getPriorityForTask.ts", "getPriorityForTask", [7], "GET", "/api/priority/getByTask?taskId=7"],
  ["getTaskDetailMeta.ts", "getTaskDetailMeta", [7], "GET", "/api/tasks/detailMeta?taskId=7"],
  ["moveTaskHandler.ts", "default", ["Doing", 9, 77, "0", 5], "PUT", "/api/tasks/moveTask", {
    section_title: "Doing", sectionId: 9, taskId: 77, ranking: "0", projectId: 5,
  }],
  ["updateLabelsAPI.ts", "deleteLabelAPI", ["l1", 3, 9], "DELETE", "/api/labels/updateLabel?labelId=l1&projectId=3&userId=9"],
  ["updateLabelsAPI.ts", "updateLabelAPI", ["New", "l1", "prompt"], "POST", "/api/labels/updateLabel", {
    value: "New", labelId: "l1", ai_prompt: "prompt",
  }],
  ["../pushNotifications.ts", "fetchPushNotificationStatus", ["dev"], "GET", "/api/notifications/getPushNotificationStatus?firebaseId=dev"],
  ["../pushNotifications.ts", "changePushNotificationStatus", ["dev", true], "POST", "/api/notifications/changePushNotificationStatus", {
    firebaseId: "dev", newStatus: true,
  }],
];

for (const [file, name, args, method, url, body] of rows) {
  test(`${file} ${name} calls @/lib/httpClient with ${method} ${url}`, async () => {
    const data = { ok: true };
    const calls = [];
    const fetch = async (...call) => {
      calls.push(call);
      return new Response(JSON.stringify(data));
    };
    const fn = load(helpers + file, fetch, baseStubs())[name];
    const result = await fn(...args);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], url);
    assert.equal(calls[0][1].method, method);
    assert.equal(calls[0][1].credentials, "same-origin");
    assert.equal(calls[0][1].body, body === undefined ? undefined : JSON.stringify(body));
    if (name === "default") assert.equal(result, true);
    else if (name === "changePushNotificationStatus") assert.equal(result, undefined);
    else if (name === "getAllFavorites") assert.deepEqual(result, { selected: data });
    else assert.deepEqual(result, data);
  });
}

test("missing ids keep their guards and issue no request", async () => {
  const fetch = async () => assert.fail("must not request");
  const stubs = baseStubs();
  assert.deepEqual(await load(helpers + "getAllFavorites.ts", fetch, stubs).getAllFavorites(null), []);
  assert.equal(await load(helpers + "getAllManageColumnsAPI.ts", fetch, stubs).getAllManageColumnsAPI(null, 9), false);
  assert.equal(await load(helpers + "getAllProjectLabels.ts", fetch, stubs).getAllProjectLabels(undefined), undefined);
  assert.equal(await load(helpers + "getPriorityForTask.ts", fetch, stubs).getPriorityForTask(null), undefined);
  await assert.rejects(
    load(helpers + "../pushNotifications.ts", fetch, stubs).fetchPushNotificationStatus(null),
    /Invalid firebaseId/,
  );
});

test("bootstrap slices still answer before the network", async () => {
  const fetch = async () => assert.fail("must not request");
  const bootstrapped = [{ id: 4 }];
  const stubs = {
    ...baseStubs(),
    "@/lib/appShellBootstrap/client": { consumeEarlyAppShellBootstrapSlice: async () => bootstrapped },
  };
  assert.deepEqual(await load(helpers + "getAllProjectsMinimal.ts", fetch, stubs).getAllProjectsMinimal("ExtraMinimal"), bootstrapped);
  assert.deepEqual(await load(helpers + "getAllFavorites.ts", fetch, stubs).getAllFavorites(12), bootstrapped);
});

test("task detail meta dedupes concurrent reads and surfaces refusal status", async () => {
  const meta = { priority: "High", estimate: "L", labels: [], followers: [] };
  const calls = [];
  const { getTaskDetailMeta } = load(helpers + "getTaskDetailMeta.ts", async (...call) => {
    calls.push(call);
    await new Promise(resolve => setImmediate(resolve));
    return new Response(JSON.stringify(meta));
  });
  assert.deepEqual(await Promise.all([getTaskDetailMeta(7), getTaskDetailMeta(7)]), [meta, meta]);
  assert.equal(calls.length, 1);
  const refused = load(helpers + "getTaskDetailMeta.ts", async () => new Response('{"message":"Denied"}', { status: 403 }));
  await assert.rejects(refused.getTaskDetailMeta(8), error => error.response.status === 403 && error.response.data.message === "Denied");
});

test("board moves count while in flight and report failures through notifyError", async () => {
  const notifications = [];
  const stubs = { ...baseStubs(), "@/lib/errors/userError": { notifyError: (error, options) => notifications.push([error, options]) } };
  let finish;
  const { default: moveTaskHandler, pendingBoardMoves } = load(
    helpers + "moveTaskHandler.ts",
    () => new Promise(resolve => { finish = resolve; }),
    stubs,
  );
  assert.equal(pendingBoardMoves(), 0);
  const move = moveTaskHandler("Doing", 9, 77, "0", 5);
  assert.equal(pendingBoardMoves(), 1);
  finish(new Response("{}"));
  assert.equal(await move, true);
  assert.equal(pendingBoardMoves(), 0);
  const failing = load(helpers + "moveTaskHandler.ts", async () => new Response("Denied", { status: 500 }), stubs).default;
  assert.equal(await failing("Doing", 9, 77, "0", 5), false);
  assert.equal(notifications.length, 1);
  assert.deepEqual(notifications[0][1], { action: "move-task", fallback: "Unable to move task" });
  assert.equal(notifications[0][0].response.status, 500);
});

test("global task create keeps its payload, status and server timing reporting", async () => {
  const records = [];
  const calls = [];
  const stubs = {
    ...baseStubs(),
    "@/lib/constants": { default: { createNewTaskGloballyRoute: "/api/tasks/createGlobally" } },
    "@/lib/analytics/productPerformance": {
      parseTaskCreateServerTiming: header => ({ raw: header }),
      recordTaskCreateResponse: record => records.push(record),
    },
    "../createTaskPayload": {
      createSerializableTaskPayload: task => ({ title: task.title, sectionId: task.sectionId, fullScreenTask: task.fullScreenTask }),
    },
  };
  const props = { userId: 985, projectId: 15, title: "New ticket", sectionId: 12, section_title: "Todo", assignees: [] };
  const fetch = async (...call) => {
    calls.push(call);
    return new Response('{"newTask":{"id":5}}', { status: 200, headers: { "server-timing": "app;dur=12" } });
  };
  const create = load(helpers + "createTaskGloballycontroller.ts", fetch, stubs).default;
  assert.deepEqual(await create(props), { resposne: { newTask: { id: 5 } }, error: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "/api/tasks/createGlobally");
  assert.equal(calls[0][1].method, "POST");
  assert.deepEqual(JSON.parse(calls[0][1].body), { title: "New ticket", sectionId: 12, fullScreenTask: true });
  assert.equal(records.length, 1);
  assert.equal(records[0].responseStatus, 200);
  assert.equal(records[0].result, "success");
  assert.deepEqual(records[0].serverTimings, { raw: "app;dur=12" });
  assert.equal(records[0].accountId, 985);
  assert.equal(records[0].projectId, 15);
  assert.ok(records[0].networkDurationMs >= 0);
  const refused = load(helpers + "createTaskGloballycontroller.ts", async () => new Response("{}", { status: 406 }), {
    ...stubs,
  }).default;
  const failure = await refused(props);
  assert.equal(failure.error, true);
  assert.equal(records.at(-1).responseStatus, 406);
  assert.equal(records.at(-1).result, "error");
  assert.equal(records.at(-1).serverTimings.raw, undefined);
});
