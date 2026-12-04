const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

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
