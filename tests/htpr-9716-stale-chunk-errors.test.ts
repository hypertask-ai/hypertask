import assert from "node:assert/strict";
import test from "node:test";

import {
  handleClientError,
  handleClientRejection,
} from "../src/components/ErrorBoundary/ClientErrorReporter";
import {
  reportClientError,
  type ClientErrorPayload,
} from "../src/lib/telemetry/reportClientError";

const page = "https://app.hypertask.ai/project?id=15";

const staleChunk = Object.assign(
  new Error(
    "Loading chunk 7177 failed.\n(error: https://app.hypertask.ai/_next/static/chunks/app/project/page-1a2b3c.js)",
  ),
  { name: "ChunkLoadError" },
);

const staleChunkEvent = {
  error: staleChunk,
  message: `Uncaught ChunkLoadError: ${staleChunk.message}`,
  filename: "https://app.hypertask.ai/_next/static/chunks/webpack-5a34f09fce79bdf8.js",
  lineno: 1,
  colno: 120442,
};

function browser(previousAttempt: string | null = null) {
  const reports: ClientErrorPayload[] = [];
  const recoveries: Array<{ url: string; attempt: number }> = [];
  const claims = new Set<string>();
  return {
    reports,
    recoveries,
    environment: {
      href: page,
      currentHref: () => page,
      previousAttempt,
      canReach: async () => true,
      claimRecovery: (href: string) => {
        if (claims.has(href)) return false;
        claims.add(href);
        return true;
      },
      releaseRecovery: (href: string) => {
        claims.delete(href);
      },
      recover: (url: string, attempt: number) => {
        recoveries.push({ url, attempt });
      },
      report: (payload: ClientErrorPayload) => {
        reports.push(payload);
      },
    },
  };
}

test("a stale chunk raised as a window error reloads the page instead of reporting a crash", async () => {
  const { reports, recoveries, environment } = browser();

  await handleClientError(staleChunkEvent, environment);

  assert.equal(reports.length, 0);
  assert.equal(recoveries.length, 1);
  assert.equal(recoveries[0]?.attempt, 1);
  assert.match(recoveries[0]?.url ?? "", /__ht_chunk_reload=1-\d+/);
});

test("a window error and a rejection from the same stale chunk share one reload", async () => {
  const { reports, recoveries, environment } = browser();

  await Promise.all([
    handleClientError(staleChunkEvent, environment),
    handleClientRejection(staleChunk, environment),
  ]);

  assert.equal(recoveries.length, 1);
  assert.equal(reports.length, 0);
});

test("still reported: an ordinary window error keeps its crash report", async () => {
  const { reports, recoveries, environment } = browser();

  await handleClientError(
    {
      error: new TypeError("Cannot read properties of undefined (reading 'id')"),
      message: "Uncaught TypeError: Cannot read properties of undefined (reading 'id')",
      filename: "https://app.hypertask.ai/_next/static/chunks/app/project/page-1a2b3c.js",
      lineno: 1,
      colno: 2,
    },
    {
      ...environment,
      canReach: async () => assert.fail("ordinary errors must not preflight a reload"),
    },
  );

  assert.equal(recoveries.length, 0);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.source, "window.onerror");
});

test("a stale chunk that outlives every reload sends no crash report, and real crashes still do", async (t) => {
  const beacons: Blob[] = [];
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { href: `${page}&__ht_chunk_reload=2-1792184614404` } },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
      sendBeacon: (_url: string, body: Blob) => beacons.push(body) > 0,
    },
  });
  t.after(() => {
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    else Reflect.deleteProperty(globalThis, "window");
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
  });

  const { recoveries, environment } = browser("2");
  await handleClientRejection(staleChunk, { ...environment, report: reportClientError });
  await handleClientError(staleChunkEvent, { ...environment, report: reportClientError });
  reportClientError({
    source: "global-error",
    message: staleChunk.message,
    stack: `ChunkLoadError: ${staleChunk.message}`,
  });
  reportClientError({
    source: "unhandledrejection",
    message:
      "Loading chunk 30223 failed.\n(error: https://app.hypertask.ai/_next/static/chunks/30223-d95174ec2fd0f42f.js)",
  });

  assert.equal(recoveries.length, 0);
  assert.equal(beacons.length, 0);

  reportClientError({ source: "global-error", message: "React error #310" });
  assert.equal(beacons.length, 1);
  assert.equal(JSON.parse(await beacons[0]!.text()).message, "React error #310");
});
