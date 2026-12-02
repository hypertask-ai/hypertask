const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function load() {
  const toasts = [];
  const reports = [];
  const toast = { error: (message, options) => toasts.push({ message, options }) };
  const { classifyUserError, notifyError } = loadModule("src/lib/errors/userError.ts", {
    "react-hot-toast": { default: toast },
    "@/lib/telemetry/reportClientError": { reportClientError: (payload) => reports.push(payload) },
  });
  return { classifyUserError, notifyError, toasts, reports };
}

const options = { action: "create-board", fallback: "Couldn't create board. Please try again." };

function axiosError(status, data, message = `Request failed with status code ${status}`) {
  return Object.assign(new Error(message), { name: "AxiosError", code: "ERR_BAD_RESPONSE", response: { status, data } });
}

test("caller mistakes land in the user bucket and show the server's own message", () => {
  const { classifyUserError } = load();
  for (const status of [400, 401, 402, 403, 404, 405, 409, 410, 413, 415, 422]) {
    const result = classifyUserError(axiosError(status, { success: false, error: `Refused ${status}`, code: "forbidden" }), options);
    assert.equal(result.bucket, "user", String(status));
    assert.equal(result.userMessage, `Refused ${status}`);
    assert.equal(result.status, status);
    assert.equal(result.code, "forbidden");
  }
  const refusal = classifyUserError(Object.assign(new Error("Board limit reached"), { code: "PLAN_LIMIT_REACHED" }), options);
  assert.equal(refusal.bucket, "user");
  assert.equal(refusal.userMessage, "Board limit reached");
});

test("a user status without a server message falls back to the action's copy", () => {
  const { classifyUserError } = load();
  const result = classifyUserError(axiosError(404, ""), options);
  assert.equal(result.bucket, "user");
  assert.equal(result.userMessage, options.fallback);
  assert.equal(result.rawMessage, "Request failed with status code 404");
});

test("HTML or plain-text error pages never reach the popup", () => {
  const { classifyUserError } = load();
  for (const [status, body] of [[502, "<html>Bad gateway</html>"], [404, "<!DOCTYPE html><html><body>Not Found</body></html>"], [413, "Request Entity Too Large"]]) {
    const result = classifyUserError(axiosError(status, body), options);
    assert.notEqual(result.bucket, "bug", String(status));
    assert.equal(result.userMessage, options.fallback, String(status));
  }
});

test("rate limits, gateway failures, timeouts and network drops land in the transient bucket", () => {
  const { classifyUserError } = load();
  for (const status of [408, 429, 502, 503, 504]) {
    assert.equal(classifyUserError(axiosError(status, {}), options).bucket, "transient", String(status));
  }
  const cases = [
    axiosError(400, { error: "Slow down", code: "rate_limited" }),
    Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }),
    new TypeError("Failed to fetch"),
    Object.assign(new Error("signal is aborted without reason"), { name: "AbortError" }),
    Object.assign(new Error("timeout of 30000ms exceeded"), { code: "ECONNABORTED" }),
    Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }),
  ];
  for (const error of cases) assert.equal(classifyUserError(error, options).bucket, "transient", error.message);
  assert.equal(classifyUserError(new TypeError("Failed to fetch"), options).userMessage, options.fallback);
  assert.equal(classifyUserError(axiosError(429, { error: "Try again in 30 seconds" }), options).userMessage, "Try again in 30 seconds");
});

test("an offline browser makes any failure transient", (t) => {
  const { classifyUserError } = load();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
    else delete globalThis.navigator;
  });
  assert.equal(classifyUserError(new Error("boom"), options).bucket, "transient");
});

test("server faults, unexpected errors and unknown rejections land in the bug bucket and never leak raw text", () => {
  const { classifyUserError } = load();
  const serverFault = classifyUserError(axiosError(500, { error: "relation \"tasks\" does not exist" }), options);
  assert.equal(serverFault.bucket, "bug");
  assert.equal(serverFault.status, 500);
  assert.equal(serverFault.userMessage, options.fallback);
  assert.equal(serverFault.rawMessage, "relation \"tasks\" does not exist");
  assert.match(serverFault.stack, /AxiosError|Error/);

  const unexpected = classifyUserError(new TypeError("Cannot read properties of undefined (reading 'id')"), options);
  assert.equal(unexpected.bucket, "bug");
  assert.equal(unexpected.userMessage, options.fallback);
  assert.equal(unexpected.rawMessage, "Cannot read properties of undefined (reading 'id')");

  for (const rejection of [undefined, null, 42, {}, { response: { status: "nope", data: "<html>" } }]) {
    const result = classifyUserError(rejection, options);
    assert.equal(result.bucket, "bug", JSON.stringify(rejection));
    assert.equal(result.userMessage, options.fallback);
  }
  assert.equal(classifyUserError(undefined, options).rawMessage, options.fallback);
});

test("explicit bucket and status overrides win over inference", () => {
  const { classifyUserError } = load();
  const validation = classifyUserError(new Error("Name is required"), { ...options, bucket: "user" });
  assert.equal(validation.bucket, "user");
  assert.equal(validation.userMessage, "Name is required");
  assert.equal(classifyUserError(axiosError(404, {}), { ...options, bucket: "bug" }).bucket, "bug");
  const overridden = classifyUserError(new Error("bad"), { ...options, status: 409 });
  assert.equal(overridden.bucket, "user");
  assert.equal(overridden.status, 409);
});

test("notifyError toasts every bucket but reports only bugs, as handled errors", () => {
  const { notifyError, toasts, reports } = load();
  notifyError(axiosError(403, { error: "You can't edit this board" }), options);
  notifyError(new TypeError("Failed to fetch"), { ...options, toastId: "create-board" });
  assert.equal(reports.length, 0);

  const result = notifyError(axiosError(500, { error: "db down", code: "db_error" }), options);
  assert.equal(result.bucket, "bug");
  assert.deepEqual(toasts, [
    { message: "You can't edit this board", options: undefined },
    { message: options.fallback, options: { id: "create-board" } },
    { message: options.fallback, options: undefined },
  ]);
  assert.equal(reports.length, 1);
  assert.deepEqual({ ...reports[0], stack: undefined }, {
    source: "notifyError",
    reportSource: "handled",
    message: "create-board: db down",
    stack: undefined,
    extra: { action: "create-board", bucket: "bug", status: 500, code: "db_error" },
  });
  assert.equal(typeof reports[0].stack, "string");
});

test("silent notifyError still reports bugs without a popup", () => {
  const { notifyError, toasts, reports } = load();
  notifyError(new Error("boom"), { ...options, silent: true });
  assert.deepEqual(toasts, []);
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].extra, { action: "create-board", bucket: "bug", status: null, code: null });
});

test("handled bug reports have their own per-page quota and never starve crash reports", async (t) => {
  const beacons = [];
  const descriptors = Object.fromEntries(["window", "navigator"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.defineProperty(globalThis, "window", { value: { location: { href: "https://app.hypertask.ai/project?id=15" } }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: { webdriver: false, userAgent: "Mozilla/5.0 Chrome/149.0", sendBeacon: (url, body) => beacons.push({ url, body }) },
    configurable: true,
    writable: true,
  });
  t.after(() => {
    for (const [name, descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const { reportClientError } = loadModule("src/lib/telemetry/reportClientError.ts");
  for (let index = 0; index < 4; index++) reportClientError({ source: "notifyError", reportSource: "handled", message: `create-board: db down ${index}` });
  for (let index = 0; index < 4; index++) reportClientError({ source: "window.onerror", message: `boom ${index}` });
  const sent = beacons.map(({ body }) => body);
  assert.equal(sent.length, 6);
  const bodies = await Promise.all(sent.map((body) => body.text()));
  assert.deepEqual(bodies.map((body) => [JSON.parse(body).source, JSON.parse(body).message]), [
    ["handled", "create-board: db down 0"],
    ["handled", "create-board: db down 1"],
    ["handled", "create-board: db down 2"],
    ["client", "boom 0"],
    ["client", "boom 1"],
    ["client", "boom 2"],
  ]);
});
