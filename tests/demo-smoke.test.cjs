const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const stubs = {};
const seedTitles = ["Seed one", "Seed two"];
const calls = {
  cleanup: [],
  provision: [],
  report: [],
};
let taskTitles = [...seedTitles];

function stubModule(relativePath, exports) {
  stubs[`@/${relativePath.replace(/^src\//, "").replace(/\.ts$/, "")}`] = exports;
}

const { NextRequest } = require("next/server");

stubModule("src/lib/cronAuthorization.ts", {
  hasValidCronAuthorization: (authorization, secret) =>
    authorization === `Bearer ${secret}`,
});
stubModule("src/lib/demo/cleanupGuest.ts", {
  deleteGuestCascade: async (userId) => calls.cleanup.push(userId),
});
stubModule("src/lib/demo/guestSeedTasks.ts", {
  GUEST_SEED_TASK_TITLES: seedTitles,
});
stubModule("src/lib/demo/provisionGuest.ts", {
  provisionGuest: async (purpose) => {
    calls.provision.push(purpose);
    return { userId: 900, projectId: 901 };
  },
});
stubModule("src/lib/errors/reportError.ts", {
  reportError: async (report) => calls.report.push(report),
});
stubModule("src/lib/prisma.ts", {
  default: {
    task: {
      findMany: async () => taskTitles.map((title) => ({ title })),
    },
  },
});

process.env.CRON_SECRET = "secret";
const { GET } = loadModule("src/app/api/cron/demo-smoke/route.ts", stubs, { cache: new Map() });

function request(authorized = true) {
  return new NextRequest("https://app.hypertask.ai/api/cron/demo-smoke", {
    headers: authorized ? { authorization: "Bearer secret" } : {},
  });
}

test.beforeEach(() => {
  taskTitles = [...seedTitles];
  calls.cleanup.length = 0;
  calls.provision.length = 0;
  calls.report.length = 0;
});

test("the demo smoke check provisions, validates, and deletes a guest", async () => {
  const response = await GET(request());

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { deleted: 1, failed: [] });
  assert.deepEqual(calls.provision, [""]);
  assert.deepEqual(calls.cleanup, [900]);
  assert.deepEqual(calls.report, []);
});

test("a failed seed assertion cleans up and reports one ticket per signature", async () => {
  taskTitles = [seedTitles[0]];

  const firstResponse = await GET(request());
  const secondResponse = await GET(request());

  assert.equal(firstResponse.status, 500);
  assert.deepEqual(await firstResponse.json(), {
    deleted: 1,
    failed: ["Demo board is missing seed tasks: Seed two"],
  });
  assert.equal(secondResponse.status, 500);
  assert.deepEqual(calls.cleanup, [900, 900]);
  assert.equal(calls.report.length, 1);
  assert.deepEqual(calls.report[0].extra, {
    errorName: "Error",
    errorMessage: "Demo board is missing seed tasks: Seed two",
    prismaCode: null,
  });
});

test("the demo smoke check rejects an unauthorized request", async () => {
  const response = await GET(request(false));

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
  assert.deepEqual(calls.provision, []);
  assert.deepEqual(calls.cleanup, []);
});
