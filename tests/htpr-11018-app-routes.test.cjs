const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const url = "https://example.invalid/api";
const env = {
  QSTASH_TOKEN: "token", QSTASH_URL: "https://qstash.example.invalid", QSTASH_CALLBACK_BASE_URL: "https://app.example.invalid",
  QSTASH_CURRENT_SIGNING_KEY: "current", QSTASH_NEXT_SIGNING_KEY: "next",
};

test("queue signature wrapper keeps the 400 for unsigned calls and verifies signed ones", async () => {
  const verified = [];
  const { withQstashSignatureAppRouter } = loadModule("src/lib/qstash.ts", {
    "./premergeStubs": { premergeStubEnabled: () => false },
    "@/lib/redis": {},
    "@upstash/qstash": {},
    "@upstash/qstash/nextjs": {
      verifySignatureAppRouter: (handler, config) => { verified.push(config); return handler; },
    },
  }, { globals: { process: { env } } });
  const route = withQstashSignatureAppRouter(async () => Response.json({ ok: true }));
  const unsigned = await route(new Request(url, { method: "POST" }));
  assert.equal(unsigned.status, 400);
  assert.equal(await unsigned.text(), "`Upstash-Signature` header is missing");
  assert.deepEqual(verified, []);
  const signed = await route(new Request(url, { method: "POST", headers: { "Upstash-Signature": "signed" } }));
  assert.equal(signed.status, 200);
  assert.deepEqual(verified, [{ currentSigningKey: "current", nextSigningKey: "next" }]);
});

test("document search answers 400, 405 and an empty 204", async () => {
  const route = loadModule("src/app/api/search/document/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/search/searchDocuments": { searchDocuments: async () => ({ status: 204, json: {} }) },
  });
  const post = (body) => route.POST(new Request(url, { method: "POST", body }));
  assert.equal((await post("{broken")).status, 400);
  assert.equal((await post("{}")).status, 400);
  assert.equal((await post(JSON.stringify({ searchQuery: "none", projectIds: [15] }))).status, 204);
  const refused = await route.GET();
  assert.equal(refused.status, 405);
  assert.equal(await refused.json(), "Method not allowed.");
});
