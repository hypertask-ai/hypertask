const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadRoute({ staleIds, failingIds = [] }) {
  const calls = { attempted: [], maxInFlight: 0 };
  let inFlight = 0;
  const route = loadModule("src/app/api/cron/cleanup-guests/route.ts", {
    "@/lib/cronAuthorization": {
      hasValidCronAuthorization: (header, secret) => header === `Bearer ${secret}`,
    },
    "@/lib/demo/cleanupGuest": {
      findStaleGuestIds: async () => staleIds,
      deleteGuestCascade: async (guestId) => {
        calls.attempted.push(guestId);
        inFlight += 1;
        calls.maxInFlight = Math.max(calls.maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, (guestId % 3) * 2));
        inFlight -= 1;
        if (failingIds.includes(guestId)) throw new Error(`boom ${guestId}`);
      },
    },
  });
  return { route, calls };
}

const request = () =>
  new NextRequest("https://app.hypertask.ai/api/cron/cleanup-guests", {
    headers: { authorization: "Bearer test-secret" },
  });

test.beforeEach(() => {
  process.env.CRON_SECRET = "test-secret";
});

test("every stale guest is attempted and failures keep input order", async () => {
  const staleIds = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
  const failingIds = [20, 13, 17];
  const { route, calls } = loadRoute({ staleIds, failingIds });
  const originalError = console.error;
  console.error = () => {};
  let body;
  try {
    body = await (await route.GET(request())).json();
  } finally {
    console.error = originalError;
  }

  assert.deepEqual(body, { deleted: 8, failed: [13, 17, 20] });
  assert.deepEqual([...calls.attempted].sort((a, b) => a - b), staleIds);
  assert.ok(calls.maxInFlight > 1, "guests should be deleted in parallel");
  assert.ok(
    calls.maxInFlight <= 4,
    `at most 4 cascades at once, saw ${calls.maxInFlight}`,
  );
});

test("an empty sweep deletes nothing", async () => {
  const { route, calls } = loadRoute({ staleIds: [] });
  assert.deepEqual(await (await route.GET(request())).json(), { deleted: 0, failed: [] });
  assert.deepEqual(calls.attempted, []);
});

test("an unauthorized caller deletes nothing", async () => {
  const { route, calls } = loadRoute({ staleIds: [1, 2] });
  const response = await route.GET(
    new NextRequest("https://app.hypertask.ai/api/cron/cleanup-guests"),
  );
  assert.equal(response.status, 401);
  assert.deepEqual(calls.attempted, []);
});
