const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const env = {
  QSTASH_TOKEN: "test", QSTASH_URL: "https://qstash.invalid", NEXT_PUBLIC_BASEURL: "https://app.invalid",
  QSTASH_CURRENT_SIGNING_KEY: "current", QSTASH_NEXT_SIGNING_KEY: "next",
};
const signed = { "@/lib/qstash": { withQstashSignatureAppRouter: (handler) => handler } };
const post = (body) => new Request("https://app.invalid/", { method: "POST", body });
const read = async (response) => [response.status, await response.json()];

const deliveries = [
  ["agentWebhookDelivery", "@/lib/agentWebhooks/delivery", "deliverAgentWebhook"],
  ["boardWebhookDelivery", "@/lib/mcp/webhooks/outboxDelivery", "deliverBoardWebhook"],
];

test("unsigned jobs keep the 400 response and start no work", async () => {
  const qstash = loadModule("src/lib/qstash.ts", {
    "@/lib/redis": { getRedis: async () => assert.fail("unsigned request reached Redis") },
    "./premergeStubs": { premergeStubEnabled: () => false },
  }, { globals: { process: { env } } });
  const fail = async () => assert.fail("unsigned request started work");
  const stubs = {
    "@/lib/qstash": qstash,
    "@/app/api/ai/_lib/taskSummaries": { generateAndStoreTaskSummary: fail },
    "@/lib/agentWebhooks/delivery": { deliverAgentWebhook: fail },
    "@/lib/mcp/webhooks/outboxDelivery": { deliverBoardWebhook: fail },
  };
  for (const name of ["agentWebhookDelivery", "boardWebhookDelivery", "FAST/generateSummaryQueue"]) {
    const route = loadModule(`src/app/api/queues/${name}/route.ts`, stubs);
    for (const method of ["GET", "POST"]) {
      const response = await route[method](new Request("https://app.invalid/", { method }));
      assert.equal(response.status, 400, `${method} ${name}`);
      assert.equal(await response.text(), "`Upstash-Signature` header is missing");
    }
  }
});

for (const [name, module, deliver] of deliveries) {
  test(`${name} validates, delivers, and stays retryable after a failure`, async () => {
    const delivered = [];
    const { POST } = loadModule(`src/app/api/queues/${name}/route.ts`, {
      ...signed,
      [module]: { [deliver]: async (id) => {
        if (id === "broken") throw new Error("delivery failed");
        delivered.push(id);
        return "delivered";
      } },
    });
    assert.deepEqual(await read(await POST(post('{"deliveryId":" one "}'))), [200, { ok: true, result: "delivered" }]);
    for (const body of ["{}", "not json", '{"deliveryId":" "}']) {
      assert.deepEqual(await read(await POST(post(body))), [400, { ok: false, error: "deliveryId is required" }]);
    }
    assert.deepEqual(await read(await POST(post('{"deliveryId":"broken"}'))), [500, { ok: false }]);
    assert.deepEqual(delivered, ["one"]);
  });
}

test("a summary job keeps its agent, refuses a missing ticket, and asks for a retry when busy", async () => {
  class SummaryRetryableError extends Error {}
  const calls = [];
  const { POST } = loadModule("src/app/api/queues/FAST/generateSummaryQueue/route.ts", {
    ...signed,
    "@/app/api/ai/_lib/taskSummaries": {
      SummaryRetryableError,
      generateAndStoreTaskSummary: async (taskId, { agentId }) => {
        calls.push([taskId, agentId]);
        if (taskId === 2) throw new SummaryRetryableError("busy");
        return taskId === 3 ? null : "summary";
      },
    },
  });
  assert.deepEqual(await read(await POST(post("{}"))), [200, { ok: false }]);
  assert.deepEqual(calls, []);
  assert.deepEqual(await read(await POST(post('{"taskId":1,"agentId":"agent-1"}'))), [200, { ok: true }]);
  assert.deepEqual(await read(await POST(post('{"taskId":2}'))), [503, { ok: false, retry: true }]);
  assert.deepEqual(await read(await POST(post('{"taskId":3}'))), [200, { skipped: true }]);
  assert.deepEqual(calls, [[1, "agent-1"], [2, undefined], [3, undefined]]);
});
