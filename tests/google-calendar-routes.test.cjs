const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

let sessionUserId;
let disconnectedUserId;
let syncChange;

const route = loadModule("src/app/api/google-calendar/connection/route.ts", {
  "@/lib/auth/getSessionUser": {
    getSessionUser: async () =>
      sessionUserId ? { userId: sessionUserId } : null,
  },
  "@/lib/googleCalendar/connection": {
    getGoogleCalendarConnection: async () => null,
    requestGoogleCalendarDisconnect: async (userId) => {
      disconnectedUserId = userId;
      return true;
    },
    setGoogleCalendarSyncEnabled: async (userId, syncEnabled) => {
      syncChange = { syncEnabled, userId };
      return true;
    },
  },
});

const request = (method, body, origin = "https://app.hypertask.ai") =>
  new NextRequest("https://app.hypertask.ai/api/google-calendar/connection", {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      origin,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

test.beforeEach(() => {
  sessionUserId = 6;
  disconnectedUserId = null;
  syncChange = null;
});

test("connection routes require a signed user and same-origin mutations", async () => {
  sessionUserId = null;
  assert.equal((await route.GET(request("GET"))).status, 401);
  assert.equal(
    (await route.PATCH(request("PATCH", { syncEnabled: false }))).status,
    401,
  );
  assert.equal((await route.DELETE(request("DELETE"))).status, 401);
  assert.equal(syncChange, null);
  assert.equal(disconnectedUserId, null);
  sessionUserId = 6;
  assert.equal(
    (
      await route.PATCH(
        request("PATCH", { syncEnabled: false }, "https://evil.example"),
      )
    ).status,
    403,
  );
  assert.equal(
    (await route.DELETE(request("DELETE", null, "https://evil.example")))
      .status,
    403,
  );
  assert.equal(syncChange, null);
  assert.equal(disconnectedUserId, null);
});

test("same-origin mutations work behind the production proxy", async () => {
  const proxiedRequest = new NextRequest(
    "http://internal:3000/api/google-calendar/connection",
    {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: "https://app.hypertask.ai",
        "x-forwarded-host": "app.hypertask.ai",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ syncEnabled: false }),
    },
  );

  assert.equal((await route.PATCH(proxiedRequest)).status, 200);
  assert.deepEqual(syncChange, { syncEnabled: false, userId: 6 });
});
