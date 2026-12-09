const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const clientPath = "src/lib/httpClient.ts";
const helpers = "src/utils/api/global/apiHelpers/";
const quiet = { log() {}, error() {} };
function load(file, fetch, stubs = {}) {
  return loadModule(file, stubs, { globals: { fetch, console: quiet } });
}

test("JSON methods preserve options, send same-origin credentials and serialize bodies", async () => {
  const calls = [];
  const client = load(clientPath, async (...args) => {
    calls.push(args);
    return new Response('{"saved":true}');
  });
  const signal = new AbortController().signal;
  for (const [name, method, body] of [
    ["getJson", "GET"], ["postJson", "POST", { id: 7 }],
    ["patchJson", "PATCH", null], ["deleteJson", "DELETE"],
  ]) {
    const options = { signal, headers: new Headers({ "X-Echo": "abc" }), cache: "no-store" };
    const result = await client[name]("/api/example", ...(body === undefined ? [options] : [body, options]));
    assert.deepEqual(result, { saved: true });
    const [url, init] = calls.at(-1);
    assert.equal(url, "/api/example");
    assert.equal(init.method, method);
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.signal, signal);
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers.get("X-Echo"), "abc");
    assert.equal(init.body, body === undefined ? undefined : JSON.stringify(body));
    assert.equal(init.headers.get("Content-Type"), body === undefined ? null : "application/json");
  }
  await client.postJson("/empty");
  assert.equal(calls.at(-1)[1].body, undefined);
});

test("POST response helpers preserve status, data and optional request bodies", async () => {
  for (const body of [undefined, { taskId: 7, userId: null }]) {
    const calls = [];
    const client = load(clientPath, async (...args) => {
      calls.push(args);
      return new Response('{"projectId":15}', {
        status: 201, statusText: "Created", headers: { "X-Result": "saved" },
      });
    });
    const response = await client.postJsonWithResponse("/api/example", body);
    assert.deepEqual(response.data, { projectId: 15 });
    assert.equal(response.status, 201);
    assert.equal(response.statusText, "Created");
    assert.equal(response.headers.get("X-Result"), "saved");
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "/api/example");
    assert.equal(calls[0][1].method, "POST");
    assert.equal(calls[0][1].credentials, "same-origin");
    assert.equal(calls[0][1].body, body === undefined ? undefined : JSON.stringify(body));
  }
});

test("POST response helpers reject HTTP and network failures without losing error details", async () => {
  for (const status of [403, 429, 500]) {
    const client = load(clientPath, async () => new Response('{"message":"Denied"}', { status }));
    await assert.rejects(client.postJsonWithResponse("/api/example", { taskId: 7 }), error => {
      assert.deepEqual(error.response, { status, data: { message: "Denied" } });
      return true;
    });
  }
  const error = new TypeError("Failed to fetch");
  const client = load(clientPath, async () => { throw error; });
  await assert.rejects(client.postJsonWithResponse("/api/example"), actual => actual === error);
});

test("empty and non-JSON success bodies retain axios return values", async () => {
  for (const [body, status, expected] of [[null, 204, ""], ["plain", 200, "plain"], ["null", 200, null]]) {
    assert.equal(await load(clientPath, async () => new Response(body, { status })).getJson("/read"), expected);
  }
});

test("HTTP errors retain response data for userError classification", async () => {
  const { classifyUserError } = loadModule("src/lib/errors/userError.ts", {
    "react-hot-toast": { default: { error() {} } },
    "@/lib/telemetry/reportClientError": { reportClientError() {} },
    "@/lib/telemetry/errorBreadcrumbs": { recordErrorBreadcrumb() {} },
  });
  for (const [status, bucket] of [[403, "user"], [429, "transient"], [500, "bug"]]) {
    const data = { message: "Server explanation" };
    const client = load(clientPath, async () => new Response(JSON.stringify(data), { status }));
    await assert.rejects(client.getJson("/denied"), error => {
      assert.ok(error instanceof Error);
      assert.deepEqual(error.response, { status, data });
      const classified = classifyUserError(error, { action: "read", fallback: "Try again" });
      assert.equal(classified.bucket, bucket);
      assert.equal(classified.status, status);
      assert.equal(classified.userMessage, bucket === "bug" ? "Try again" : data.message);
      return true;
    });
  }
  const client = load(clientPath, async () => new Response("Bad gateway", { status: 502 }));
  await assert.rejects(client.deleteJson("/read"), error => error.response.status === 502 && error.response.data === "Bad gateway");
});

test("network and abort errors propagate unchanged", async () => {
  for (const error of [new TypeError("Failed to fetch"), new DOMException("Aborted", "AbortError")]) {
    const client = load(clientPath, async () => { throw error; });
    await assert.rejects(client.getJson("/read"), actual => actual === error);
  }
});

const cases = [
  ["archiveTask.ts", "default", [7, "Archive", { projectId: 2, sectionId: 3 }], "POST", "/api/tasks/(un)archive", { taskId: 7, status: "Archive", column: { projectId: 2, sectionId: 3 } }],
  ["deleteTask.ts", "deleteTaskAPI", [7], "POST", "/api/queues/tasks/taskDeleteReminder", { taskId: 7 }],
  ["getSectionsForMoveTask.ts", "getSectionsForMoveTask", [2], "POST", "/api/section/getProjectSections", { projectId: 2 }],
  ["../Trash/getTrashByProjectIdAPI.ts", "getTrashByProjectIdAPI", [2], "POST", "/api/trash/getTrashByProjectId?projectId=2"],
  ["getAllMembersForAssign.ts", "getMembersOwnersForAssignees", [2], "GET", "/api/members/getAllForAssignees?projectId=2"],
  ["getAllReminders.ts", "getAllReminders", [7], "GET", "/api/reminders/getAll?userId=7"],
  ["getAllTaskLabels.ts", "getAllTaskLabels", [7], "GET", "/api/labels/getByTask?taskId=7"],
  ["getEstimateForTask.ts", "getEstimateForTask", [7], "GET", "/api/estimate/getByTask?taskId=7"],
];
const metaPath = "./getTaskDetailMeta";
for (const [file, name, args, method, url, body] of cases) {
  const path = file.startsWith("../Trash") ? "src/utils/api/Trash/getTrashByProjectIdAPI.ts" : helpers + file;
  test(`${name} preserves endpoint, payload, result and rejection`, async () => {
    const data = [{ id: 7 }];
    const calls = [];
    const fetch = async (...args) => { calls.push(args); return new Response(JSON.stringify(data)); };
    const stubs = {
      [metaPath]: { hasSessionCookie: () => false },
      "@/lib/constants": { default: { archiveUnarchiveTaskRoute: "/api/tasks/(un)archive" } },
    };
    const fn = load(path, fetch, stubs)[name];
    assert.deepEqual(await fn(...args), name === "default" ? undefined : data);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], url);
    assert.equal(calls[0][1].method, method);
    assert.equal(calls[0][1].body, body === undefined ? undefined : JSON.stringify(body));
    const error = new Error("network");
    const failing = load(path, async () => { throw error; }, stubs)[name];
    await assert.rejects(failing(...args), actual => actual === error);
    const refused = load(path, async () => new Response('{"message":"Denied"}', { status: 403 }), stubs)[name];
    await assert.rejects(refused(...args), actual => actual.response.status === 403 && actual.response.data.message === "Denied");
  });
}

test("optional reads keep guards, session metadata and null label fallback", async () => {
  for (const [file, name, field] of [
    ["getAllReminders.ts", "getAllReminders"],
    ["getAllTaskLabels.ts", "getAllTaskLabels", "labels"],
    ["getEstimateForTask.ts", "getEstimateForTask", "estimate"],
  ]) {
    const fetch = async () => { throw new Error("Unexpected fetch"); };
    const value = field === "labels" ? ["label"] : 0;
    const stubs = { [metaPath]: { hasSessionCookie: () => true, getTaskDetailMeta: async id => {
      assert.equal(id, 7);
      return { [field]: value };
    } } };
    const fn = load(helpers + file, fetch, stubs)[name];
    assert.equal(await fn(null), undefined);
    assert.equal(await fn(0), undefined);
    if (field) assert.deepEqual(await fn(7), value);
  }
  const labels = load(helpers + "getAllTaskLabels.ts", async () => new Response("null"), {
    [metaPath]: { hasSessionCookie: () => false },
  });
  assert.deepEqual(await labels.getAllTaskLabels(7), []);
});

test("notification archive keeps its raw Response and echo headers", async () => {
  const response = new Response("Denied", { status: 403 });
  const calls = [];
  const { archiveTaskNotification } = load(helpers + "archiveTaskNotificationsAPI.ts", async (...args) => {
    calls.push(args);
    return response;
  }, { "@/lib/realtime/client": { realtimeEchoHeaders: () => ({ "X-Echo": "abc" }) } });
  assert.equal(await archiveTaskNotification(0, 9), undefined);
  assert.equal(calls.length, 0);
  assert.equal(await archiveTaskNotification(7, 9), response);
  assert.deepEqual(calls, [["/api/notifications/markAsDone", {
    method: "POST", headers: { "X-Echo": "abc", "Content-Type": "application/json" },
    body: '{"taskId":7,"userId":9}',
  }]]);
});

test("push status query keeps delegation and enablement", async () => {
  const status = { enabled: true };
  const { useGetPushNotificationStatus } = loadModule("src/hooks/MultiPages/Sidebar/useGetPushNotificationStatus.ts", {
    "@tanstack/react-query": { useQuery: options => options },
    "@/utils/api/global/pushNotifications": { fetchPushNotificationStatus: async token => {
      assert.equal(token, "token");
      return status;
    } },
  });
  const query = useGetPushNotificationStatus("token", status);
  assert.equal(query.enabled, true);
  assert.equal(query.initialData, status);
  assert.equal(await query.queryFn(), status);
  assert.equal(useGetPushNotificationStatus(null).enabled, false);
});
