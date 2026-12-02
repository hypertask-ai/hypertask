const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");

function errorsRoute() {
  const reports = [];
  const { POST } = load("src/app/api/errors/route.ts", {
    "@/lib/errors/reportError": { reportError: async (report) => { reports.push(report); } },
    "@/lib/redis": { getRedis: async () => ({ incr: async () => 1, expire: async () => 1 }) },
  });
  const post = (body) => POST(new NextRequest("https://app.hypertask.ai/api/errors", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  }));
  return { post, reports };
}

test("HTPR-9716 a stale chunk report from a tab on an older bundle never reaches error tracking", async () => {
  const { post, reports } = errorsRoute();

  for (const message of [
    "Loading chunk 7177 failed.\n(error: https://app.hypertask.ai/_next/static/chunks/app/project/page-1a2b3c.js)",
    "Loading chunk 30223 failed.\n(error: https://app.hypertask.ai/_next/static/chunks/30223-d95174ec2fd0f42f.js)",
    "Loading CSS chunk 512 failed.\n(/_next/static/css/512.css)",
  ]) {
    const response = await post({
      source: "client",
      message,
      url: "https://app.hypertask.ai/project?id=15&__ht_chunk_reload=2-1792184614404",
      extra: { origin: "global-error" },
    });
    assert.equal(response.status, 204);
  }
  assert.equal(reports.length, 0);
});

test("still reported: real client crashes and handled server reports reach error tracking", async () => {
  const { post, reports } = errorsRoute();

  await post({ source: "client", message: "React error #310", extra: { origin: "global-error" } });
  await post({ source: "handled", message: "Loading chunk 7177 failed." });

  assert.deepEqual(reports.map((report) => [report.source, report.message]), [
    ["client", "React error #310"],
    ["handled", "Loading chunk 7177 failed."],
  ]);
});
