import assert from "node:assert/strict";
import test from "node:test";

import {
  handleClientError,
  handleClientRejection,
} from "../src/components/ErrorBoundary/ClientErrorReporter";
import type { ClientErrorPayload } from "../src/lib/telemetry/reportClientError";

const page = "https://app.hypertask.ai/project?id=15";
const staleChunk = Object.assign(
  new Error("Loading chunk 7177 failed.\n(error: https://app.hypertask.ai/_next/static/chunks/app/project/page-1a2b3c.js)"),
  { name: "ChunkLoadError" },
);
const windowError = (error: Error) => ({ error, message: `Uncaught ${error.message}`, filename: "", lineno: 0, colno: 0 });

function browser() {
  const reports: ClientErrorPayload[] = [];
  const recoveries: Array<{ url: string; attempt: number }> = [];
  const claims = new Set<string>();
  const environment = {
    href: page,
    currentHref: () => page,
    previousAttempt: null,
    canReach: async () => true,
    claimRecovery: (href: string) => !claims.has(href) && Boolean(claims.add(href)),
    releaseRecovery: (href: string) => void claims.delete(href),
    recover: (url: string, attempt: number) => void recoveries.push({ url, attempt }),
    report: (payload: ClientErrorPayload) => void reports.push(payload),
  };
  return { reports, recoveries, environment };
}

test("a stale chunk raised as a window error reloads the page instead of reporting a crash", async () => {
  const { reports, recoveries, environment } = browser();
  await handleClientError(windowError(staleChunk), environment);
  assert.equal(reports.length, 0);
  assert.equal(recoveries.length, 1);
  assert.match(recoveries[0]?.url ?? "", /__ht_chunk_reload=1-\d+/);
});

test("a window error and a rejection from the same stale chunk share one reload", async () => {
  const { reports, recoveries, environment } = browser();
  await Promise.all([handleClientError(windowError(staleChunk), environment), handleClientRejection(staleChunk, environment)]);
  assert.equal(recoveries.length, 1);
  assert.equal(reports.length, 0);
});

test("still reported: an ordinary window error keeps its crash report", async () => {
  const { reports, recoveries, environment } = browser();
  await handleClientError(windowError(new TypeError("Cannot read properties of undefined (reading 'id')")), environment);
  assert.equal(recoveries.length, 0);
  assert.equal(reports[0]?.source, "window.onerror");
});
