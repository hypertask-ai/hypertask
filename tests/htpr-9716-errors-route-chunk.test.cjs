const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");

test("HTPR-9716 the errors endpoint drops client chunk failures from tabs on an older bundle", async () => {
  const reports = [];
  const { POST } = load("src/app/api/errors/route.ts", {
    "@/lib/errors/reportError": { reportError: async (report) => { reports.push(report); } },
    "@/lib/redis": { getRedis: async () => ({ incr: async () => 1, expire: async () => 1 }) },
  });
  const post = (body) => POST(new NextRequest("https://app.hypertask.ai/api/errors", { method: "POST", body: JSON.stringify(body) }));
  const staleChunk = "Loading chunk 7177 failed.\n(error: https://app.hypertask.ai/_next/static/chunks/app/project/page-1a2b3c.js)";

  assert.equal((await post({ source: "client", message: staleChunk })).status, 204);
  assert.equal(reports.length, 0);

  await post({ source: "client", message: "React error #310" });
  await post({ source: "handled", message: staleChunk });
  assert.deepEqual(reports.map((report) => report.source), ["client", "handled"]);
});
