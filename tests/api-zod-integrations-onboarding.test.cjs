const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("GitHub install validates JSON and forms before looking up a board", async () => {
  const ids = [];
  const { POST } = loadModule("src/app/api/github/install/route.ts", {
    "@/app/api/github/_lib": {
      getGithubConnectPrincipal: async () => ({ status: "allowed", source: "cli-bearer", userId: 1 }),
      noStore: (body, status) => Response.json(body, { status }),
      redirectWithAttempt: () => new Response(null, { status: 303 }),
    },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/github/appConfig": { getGithubAppConfig: () => ({ slug: "test", stateSecret: "test" }) },
    "@/lib/github/installAuthority": { findBoardGithubAdmin: async (_, projectId) => {
      ids.push(projectId);
      return { projectId, teamId: "team" };
    } },
    "@/lib/github/oauthState": { createGithubInstallAttempt: () => ({ state: "test", nonce: "test" }) },
  });
  const send = (body, type = "application/json") => POST(new Request("https://app.test/api/github/install", {
    method: "POST", headers: { "content-type": type }, body,
  }));
  for (const projectId of [1, "42", 2147483647, "2147483647"]) {
    assert.equal((await send(JSON.stringify({ projectId, ignored: true }))).status, 303);
    assert.equal(ids.at(-1), Number(projectId));
  }
  assert.equal((await send("projectId=42", "application/x-www-form-urlencoded")).status, 303);
  assert.equal(ids.at(-1), 42);
  const validLookups = ids.length;
  for (const body of ["{", "null", "[]", "{}", ...[
    0, -1, 1.5, true, null, [], {}, "01", " 1", "1e2", 2147483648, "2147483648", Number.MAX_SAFE_INTEGER + 1,
  ].map(projectId => JSON.stringify({ projectId }))]) {
    const response = await send(body);
    assert.equal(response.status, 400, body);
    assert.deepEqual(await response.json(), { error: "A board projectId is required" });
  }
  assert.equal((await send("projectId=2147483648", "application/x-www-form-urlencoded")).status, 400);
  assert.equal(ids.length, validLookups);
});
