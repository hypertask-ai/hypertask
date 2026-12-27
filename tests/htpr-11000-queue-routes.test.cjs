const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const names = [
  "AiSummary/generateSummaryAfterUpsertionReminder",
  "FAST/upsertTaskOnActivityQueue",
  "FAST/generateCommentSummaryQueue",
  "Ai/upsertAllTasksByTeamIdQueue",
];
const env = {
  QSTASH_TOKEN: "test", QSTASH_URL: "https://qstash.invalid", NEXT_PUBLIC_BASEURL: "https://app.invalid",
  QSTASH_CURRENT_SIGNING_KEY: "current", QSTASH_NEXT_SIGNING_KEY: "next",
};

test("unsigned deliveries keep the 400 response on every method", async () => {
  const qstash = loadModule("src/lib/qstash.ts", {
    "@/lib/redis": { getRedis: async () => assert.fail("unsigned request reached Redis") },
    "./premergeStubs": { premergeStubEnabled: () => false },
  }, { globals: { process: { env } } });
  for (const name of names) {
    const route = loadModule(`src/app/api/queues/${name}/route.ts`, {
      "@/lib/qstash": qstash,
      "@/app/api/ai/_lib/commentSummaries": {},
    });
    for (const method of ["GET", "POST"]) {
      const response = await route[method](new Request("https://app.invalid/", { method }));
      assert.equal(response.status, 400, `${method} ${name}`);
      assert.equal(await response.text(), "`Upstash-Signature` header is missing");
    }
  }
});
