const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { getJsonWithResponse, postJsonWithResponse, postFormDataWithResponse } = loadModule("src/lib/httpClient.ts");
const { planLimitRefusalMessage } = loadModule("src/lib/planLimitsClient.ts");

test("JSON calls preserve status, payload, headers, credentials and abort signal", async t => {
  const signal = new AbortController().signal;
  const calls = [];
  t.mock.method(global, "fetch", async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ unified: "heart" }), { status: 202, headers: { "x-result": "ok" } });
  });
  const response = await postJsonWithResponse("/api/comments/addReaction", { commentId: 7 }, { signal, headers: { "x-echo": "event" } });
  assert.equal(response.status, 202);
  assert.deepEqual(response.data, { unified: "heart" });
  assert.equal(response.headers.get("x-result"), "ok");
  assert.equal(calls[0].url, "/api/comments/addReaction");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.body, '{"commentId":7}');
  assert.equal(calls[0].options.credentials, "same-origin");
  assert.equal(calls[0].options.signal, signal);
  assert.equal(calls[0].options.headers.get("x-echo"), "event");
  assert.equal(calls[0].options.headers.get("Content-Type"), "application/json");
  assert.equal((await getJsonWithResponse("/api/users/preferences")).status, 202);
  assert.equal(calls[1].options.method, "GET");
  assert.equal(calls[1].options.body, undefined);
});

test("metadata reads preserve taskId, cancellation and satellite cache values through fetch", async t => {
  const { QueryClient } = require("@tanstack/react-query");
  const { fetchTaskDetailMeta } = loadModule("src/lib/taskDetailReads.ts");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  t.after(() => client.clear());
  const data = { priority: 2, estimate: 5, labels: [7], followers: [985] };
  t.mock.method(global, "fetch", async (url, options) => {
    assert.equal(url, "/api/tasks/detailMeta?taskId=42");
    assert.equal(options.method, "GET");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    return new Response(JSON.stringify(data));
  });
  assert.deepEqual(await fetchTaskDetailMeta(client, 42), data);
  for (const [field, prefix] of [["priority", "priority"], ["estimate", "estimate"], ["labels", "taskLabels"], ["followers", "followersFor:"]]) {
    assert.deepEqual(client.getQueryData([prefix, 42]), data[field]);
  }
});

test("shared client plan refusals keep the server message", async t => {
  t.mock.method(global, "fetch", async () => new Response(JSON.stringify({ code: "PLAN_LIMIT_REACHED", message: "Team is full" }), { status: 402 }));
  await assert.rejects(postJsonWithResponse("/api/tasks/create", {}), error => planLimitRefusalMessage(error) === "Team is full");
});

test("multipart uploads preserve FormData, progress, purpose and server errors", async t => {
  let xhr;
  const previous = global.XMLHttpRequest;
  global.XMLHttpRequest = class {
    upload = {};
    headers = {};
    constructor() { xhr = this; }
    open(...args) { this.openArgs = args; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(body) { this.body = body; }
  };
  t.after(() => { if (previous === undefined) delete global.XMLHttpRequest; else global.XMLHttpRequest = previous; });
  const body = new FormData();
  body.append("files", new Blob(["photo"]), "photo.png");
  const progress = [];
  const options = { headers: { "x-upload-purpose": "task-attachment-link" }, onUploadProgress: event => progress.push(event.loaded / event.total) };
  const pending = postFormDataWithResponse("/api/tasks/n8nUpload", body, options);
  assert.deepEqual(xhr.openArgs, ["POST", "/api/tasks/n8nUpload", true]);
  assert.equal(xhr.body, body);
  assert.deepEqual(xhr.headers, { "x-upload-purpose": "task-attachment-link" });
  xhr.upload.onprogress({ loaded: 5, total: 10 });
  xhr.status = 200;
  xhr.responseText = '{"fileUrls":["photo.png"]}';
  xhr.onload();
  assert.deepEqual(await pending, { data: { fileUrls: ["photo.png"] } });
  assert.deepEqual(progress, [0.5]);
  for (const status of [402, 413, 500]) {
    const failed = postFormDataWithResponse("/api/tasks/n8nUpload", body);
    xhr.status = status;
    xhr.responseText = '{"error":"Upload refused"}';
    xhr.onload();
    await assert.rejects(failed, error => error.response.status === status && error.response.data.error === "Upload refused");
  }
  for (const event of ["onerror", "onabort"]) {
    const failed = postFormDataWithResponse("/api/tasks/n8nUpload", body);
    xhr[event]();
    await assert.rejects(failed, Error);
  }
});
