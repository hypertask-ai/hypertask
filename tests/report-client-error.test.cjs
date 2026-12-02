const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(
  path.join(root, "src/lib/telemetry/reportClientError.ts"),
  "utf8"
);
const chunkErrorModule = { exports: {} };
new Function("module", "exports", ts.transpileModule(
  fs.readFileSync(path.join(root, "src/utils/helperFunctions/isChunkLoadError.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
).outputText)(chunkErrorModule, chunkErrorModule.exports);
const { isChunkLoadError } = chunkErrorModule.exports;

function loadReportClientError(context) {
  const javascript = source
    .replace("import { isChunkLoadError } from '@/utils/helperFunctions/isChunkLoadError'\n", "")
    .replace(/export type ClientErrorPayload = \{[\s\S]*?\n\}\n/, "")
    .replace(
      "export function reportClientError(payload: ClientErrorPayload)",
      "function reportClientError(payload)"
    );
  assert.notEqual(javascript, source, "TypeScript source projection failed");
  assert.doesNotMatch(javascript, /^import /m, "reportClientError gained an import the test does not provide");
  vm.runInNewContext(
    `${javascript}\nthis.reportClientError = reportClientError`,
    { isChunkLoadError, ...context }
  );
  return context.reportClientError;
}

test("client error reporting ignores only expected navigation AbortErrors", () => {
  const beacons = [];
  const reportClientError = loadReportClientError({
    Blob,
    navigator: {
      webdriver: false,
      userAgent: "Mozilla/5.0 Chrome/149.0",
      sendBeacon(url, body) {
        beacons.push({ url, body });
        return true;
      },
    },
    window: { location: { href: "https://app.hypertask.ai/detail/project-339/1487" } },
  });

  reportClientError({
    source: "unhandledrejection",
    message: "signal is aborted without reason",
    stack: "AbortError: signal is aborted without reason\n    at cleanup",
  });
  assert.equal(beacons.length, 0, "navigation AbortErrors are expected cancellation");

  reportClientError({
    source: "window.onerror",
    message: "signal is aborted without reason",
    stack: "Error: signal is aborted without reason",
  });
  assert.equal(beacons.length, 1, "other errors with similar prose still report");
});

test("client error reporting ignores only React Fizz discarded-segment races", () => {
  const beacons = [];
  const reportClientError = loadReportClientError({
    Blob,
    navigator: {
      webdriver: false,
      userAgent: "Mozilla/5.0 Chrome/151.0",
      sendBeacon(url, body) {
        beacons.push({ url, body });
        return true;
      },
    },
    window: { location: { href: "https://app.hypertask.ai/detail/project-339/1566" } },
  });

  reportClientError({
    source: "window.onerror",
    message: "Cannot read properties of null (reading 'parentNode')",
    stack:
      "TypeError: Cannot read properties of null (reading 'parentNode')\n" +
      "    at $RS (https://app.hypertask.ai/detail/project-339/1566:13:226477)",
  });
  assert.equal(beacons.length, 0, "discarded Fizz segments are expected cleanup");

  reportClientError({
    source: "window.onerror",
    message:
      "Uncaught TypeError: Cannot read properties of null (reading 'parentNode')",
    stack:
      "TypeError: Cannot read properties of null (reading 'parentNode')\n" +
      "    at $RS (https://app.hypertask.ai/detail/project-339/1566:13:226477)",
  });
  assert.equal(
    beacons.length,
    0,
    "Chrome's Uncaught TypeError prefix is the same discarded Fizz race",
  );

  reportClientError({
    source: "window.onerror",
    message: 'can\'t access property "parentNode", b is null',
    stack:
      "$RS@https://app.hypertask.ai/detail/project-2313/9:13:73076\n" +
      "@https://app.hypertask.ai/detail/project-2313/9:13:73150",
  });
  assert.equal(
    beacons.length,
    0,
    "Firefox's message and stack syntax describe the same discarded Fizz race",
  );

  reportClientError({
    source: "window.onerror",
    message: 'TypeError: can\'t access property "parentNode", b is null',
    stack:
      "$RS@https://app.hypertask.ai/detail/project-2313/9:13:73220\n" +
      "@https://app.hypertask.ai/detail/project-2313/9:13:73294",
  });
  assert.equal(
    beacons.length,
    0,
    "Firefox may prefix the same window error message with TypeError",
  );

  reportClientError({
    source: "window.onerror",
    message: "TypeError: b is null",
    stack:
      "$RS@https://app.hypertask.ai/detail/project-339/1677:40:137275\n" +
      "@https://app.hypertask.ai/detail/project-339/1677:40:137349",
  });
  assert.equal(
    beacons.length,
    0,
    "Firefox 136 reports the same discarded Fizz race as TypeError: b is null",
  );

  reportClientError({
    source: "window.onerror",
    message: "Cannot read properties of null (reading 'parentNode')",
    stack: "TypeError: Cannot read properties of null (reading 'parentNode')\n    at updateTask (app.js:1:2)",
  });
  assert.equal(beacons.length, 1, "application parentNode failures still report");

  reportClientError({
    source: "window.onerror",
    message: 'can\'t access property "parentNode", b is null',
    stack: "updateTask@https://app.hypertask.ai/app.js:1:2",
  });
  assert.equal(
    beacons.length,
    2,
    "Firefox application failures with the same message still report",
  );

  reportClientError({
    source: "unhandledrejection",
    message: "Cannot read properties of null (reading 'parentNode')",
    stack: "TypeError: Cannot read properties of null (reading 'parentNode')\n    at $RS (https://app.hypertask.ai/:1:2)",
  });
  assert.equal(beacons.length, 3, "non-window failures still report");
});

test("Firefox TypeError ident is null without $RS still reports", () => {
  const beacons = [];
  const reportClientError = loadReportClientError({
    Blob,
    navigator: {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0",
      sendBeacon(url, body) {
        beacons.push({ url, body });
        return true;
      },
    },
    window: { location: { href: "https://app.hypertask.ai/detail/project-15/6423" } },
  });

  reportClientError({
    source: "window.onerror",
    message: "TypeError: b is null",
    stack:
      "updateTask@https://app.hypertask.ai/app.js:1:2\n" +
      "@https://app.hypertask.ai/app.js:1:40",
  });
  assert.equal(
    beacons.length,
    1,
    "application TypeError ident is null without $RS still reports",
  );
});

test("prefixed Firefox application parentNode failures still report", () => {
  const beacons = [];
  const reportClientError = loadReportClientError({
    Blob,
    navigator: {
      webdriver: false,
      userAgent: "Mozilla/5.0 Firefox/152.0",
      sendBeacon(url, body) {
        beacons.push({ url, body });
        return true;
      },
    },
    window: { location: { href: "https://app.hypertask.ai/project?id=15" } },
  });

  reportClientError({
    source: "window.onerror",
    message: 'TypeError: can\'t access property "parentNode", b is null',
    stack: "updateTask@https://app.hypertask.ai/app.js:1:2",
  });
  assert.equal(beacons.length, 1);
});

test("client error reporting ignores only bare Android-shell transport failures", () => {
  const beacons = [];
  const navigator = {
    webdriver: false,
    userAgent: "Mozilla/5.0 Android 16 wv HypertaskApp",
    sendBeacon(url, body) {
      beacons.push({ url, body });
      return true;
    },
  };
  const reportClientError = loadReportClientError({
    Blob,
    navigator,
    window: { location: { href: "https://app.hypertask.ai/detail/project-2312/1" } },
  });

  reportClientError({
    source: "unhandledrejection",
    message: "Failed to fetch",
    stack: "TypeError: Failed to fetch\n    at nativeFetch",
  });
  assert.equal(beacons.length, 0, "Android transport failures are expected noise");

  reportClientError({
    source: "global-error",
    message: "network error",
    stack: "TypeError: network error",
  });
  assert.equal(
    beacons.length,
    0,
    "Android WebView lowercase network errors are expected transport noise",
  );

  navigator.userAgent = "Mozilla/5.0 Chrome/151.0";
  reportClientError({
    source: "unhandledrejection",
    message: "Failed to fetch",
    stack: "TypeError: Failed to fetch\n    at appCode",
  });
  assert.equal(beacons.length, 1, "the same desktop fetch failure remains actionable");

  reportClientError({
    source: "global-error",
    message: "network error",
    stack: "TypeError: network error",
  });
  assert.equal(beacons.length, 1, "a bare desktop network error is also transport noise");

  reportClientError({
    source: "global-error",
    message: "network error",
    stack: "TypeError: network error\n    at loadTask (https://app.hypertask.ai/app.js:1:2)",
  });
  assert.equal(beacons.length, 2, "a network error with an application frame remains actionable");
});

for (const source of ["global-error", "unhandledrejection"]) {
  for (const stack of [undefined, "", "Error: network error", "TypeError: network error\n"]) {
    test(`HTPR-7570 filters only bare ${source} transport noise (${JSON.stringify(stack)})`, async () => {
      const beacons = [];
      const report = loadReportClientError({
        Blob,
        navigator: {
          webdriver: false,
          userAgent: "Mozilla/5.0 Chrome/151.0",
          sendBeacon(_url, body) { beacons.push(body); return true; },
        },
        window: { location: { href: "https://app.hypertask.ai/detail/project-7049/1" } },
      });
      for (let i = 0; i < 4; i++) report({ source, message: "network error", stack });
      assert.equal(beacons.length, 0);
      report({ source: "RootErrorBoundary", message: "Cannot read properties of undefined", stack: "TypeError: Cannot read properties of undefined\n    at TaskDetail (https://app.hypertask.ai/app.js:1:2)" });
      assert.equal(beacons.length, 1, "noise does not consume the real-crash report budget");
      const body = JSON.parse(await beacons[0].text());
      assert.equal(body.extra.origin, "RootErrorBoundary");
      assert.match(body.stack, /TaskDetail/);
    });
  }
}

for (const evidence of [
  { stack: "Error: network error\n    at loadTask (https://app.hypertask.ai/app.js:1:2)" },
  { stack: "loadTask@https://app.hypertask.ai/app.js:1:2" },
  { componentStack: "\n    at TaskDetail" },
  { digest: "task-render-failed" },
  { source: "RootErrorBoundary" },
  { source: "window.onerror" },
  { message: "network error while saving task" },
  { stack: "TypeError: Failed to fetch" },
]) {
  test(`HTPR-7570 still reports actionable network errors ${JSON.stringify(evidence)}`, () => {
    const beacons = [];
    const report = loadReportClientError({
      Blob,
      navigator: {
        webdriver: false,
        userAgent: "Mozilla/5.0 Chrome/151.0",
        sendBeacon(_url, body) { beacons.push(body); return true; },
      },
      window: { location: { href: "https://app.hypertask.ai/detail/project-7049/1" } },
    });
    report({ source: "global-error", message: "network error", ...evidence });
    assert.equal(beacons.length, 1);
  });
}

test("client error reporting filters expected browser noise and records the browser", async () => {
  const beacons = [];
  const navigator = {
    webdriver: false,
    userAgent: "Mozilla/5.0 Chrome/126.0",
    sendBeacon(url, body) {
      beacons.push({ url, body });
      return true;
    },
  };
  const reportClientError = loadReportClientError({
    Blob,
    navigator,
    window: { location: { href: "https://app.hypertask.ai/inbox" } },
    fetch() {
      throw new Error("sendBeacon should be used in this test");
    },
  });

  reportClientError({
    source: "unhandledrejection",
    message: "Request failed with status code 401",
  });
  assert.equal(beacons.length, 0, "expired-session 401s are expected auth recovery");

  reportClientError({
    source: "unhandledrejection",
    message: "Request failed with status code 403",
  });
  assert.equal(beacons.length, 1, "other HTTP status failures must still report");

  navigator.webdriver = true;
  reportClientError({ source: "global-error", message: "React error #310" });
  assert.equal(beacons.length, 1, "WebDriver crashes are automated QA noise");

  navigator.webdriver = false;
  navigator.userAgent = "Mozilla/5.0 HeadlessChrome/126.0";
  reportClientError({ source: "global-error", message: "React error #310" });
  assert.equal(beacons.length, 1, "HeadlessChrome crashes are automated QA noise");

  navigator.userAgent = `Browser/${"x".repeat(240)}`;
  reportClientError({ source: "window.onerror", message: "Real browser crash" });
  assert.equal(beacons.length, 2);

  const body = JSON.parse(await beacons[1].body.text());
  assert.equal(beacons[1].url, "/api/errors");
  assert.equal(body.extra.userAgent, navigator.userAgent.slice(0, 200));
  assert.equal(body.extra.userAgent.length, 200);

  navigator.userAgent = "Mozilla/5.0 Chrome/151.0";
  reportClientError({
    source: "hydration-recoverable",
    message: "React hydration mismatch",
    extra: {
      hydrationDom: "x".repeat(5000),
      hydrationMutations: "children:main:added=font",
      origin: "spoofed",
    },
  });
  const diagnosticBody = JSON.parse(await beacons[2].body.text());
  assert.equal(diagnosticBody.extra.hydrationDom.length, 4000);
  assert.equal(
    diagnosticBody.extra.hydrationMutations,
    "children:main:added=font"
  );
  assert.equal(diagnosticBody.extra.origin, "hydration-recoverable");
});

test("HTPR-9716 client error reporting drops every chunk load failure without spending the crash budget", async () => {
  const beacons = [];
  const reportClientError = loadReportClientError({
    Blob,
    performance: { now: () => 300_000 },
    navigator: {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
      sendBeacon(url, body) {
        beacons.push({ url, body });
        return true;
      },
    },
    window: { location: { href: "https://app.hypertask.ai/login?__ht_chunk_reload=2-1792184614404" } },
  });

  for (const source of ["global-error", "unhandledrejection", "window.onerror", "RootErrorBoundary"]) {
    for (const message of [
      "Loading chunk 7177 failed.\n(error: https://app.hypertask.ai/_next/static/chunks/app/project/page-1a2b3c.js)",
      "Loading chunk 30223 failed.\n(error: https://app.hypertask.ai/_next/static/chunks/30223-d95174ec2fd0f42f.js)",
      "Loading chunk 94716 failed.\n(timeout: https://app.hypertask.ai/_next/static/chunks/94716-d95174ec2fd0f42f.js)",
      "Loading CSS chunk 512 failed.\n(/_next/static/css/512.css)",
      "Failed to fetch dynamically imported module: https://app.hypertask.ai/_next/static/chunks/x.js",
    ]) {
      reportClientError({ source, message });
    }
  }
  assert.equal(beacons.length, 0, "chunk failures are deploy skew or network, never a code crash");

  reportClientError({ source: "global-error", message: "React error #310" });
  assert.equal(beacons.length, 1, "a real crash after chunk noise still reports");
  const body = JSON.parse(await beacons[0].body.text());
  assert.equal(body.message, "React error #310");
});
