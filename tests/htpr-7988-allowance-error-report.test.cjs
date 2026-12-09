const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const policy = loadModule("src/lib/aiAllowancePolicy.ts");

function reporter({ captured = true } = {}) {
  const calls = { captures: [], tickets: [] };
  const stubs = {
    "@/lib/prisma": { __esModule: true, default: {
      section: { findMany: async () => [{ id: 4389, section_title: "Bugs" }] },
      label: { findFirst: async () => null },
    } },
    "@/lib/redis": { getRedis: async () => ({ set: async () => "OK", incr: async () => 1, expire: async () => 1 }) },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => ({ project: { uniqueIdentifier: "HTPR", teamId: "fixture" } }),
      createTask: async (task) => calls.tickets.push(task),
    },
    "./symbolicateStack": { symbolicateStack: async (stack) => ({ stack, resolvedFrames: 0 }) },
    "@/lib/telemetry/posthogErrorTracking": { capturePostHogException: async (report) => {
      calls.captures.push(report);
      return captured;
    } },
  };
  const { reportError } = loadModule("src/lib/errors/reportError.ts", stubs, { globals: { process: { env: { NODE_ENV: "production", VERCEL_ENV: "production", ERROR_BOARD_PROJECT_ID: "15" } }, console: { log() {}, error() {} } } });
  return { reportError, calls };
}

for (const message of [policy.SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE, policy.DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE]) {
  test(`expected allowance refusal never enters either error sink: ${message}`, async () => {
    for (const source of ["handled", "server"]) {
      const { reportError, calls } = reporter({ captured: false });
      await reportError({ message, source, url: "/api/ai/task-questions" });
      assert.equal(calls.captures.length, 0);
      assert.equal(calls.tickets.length, 0);
    }
  });
}

test("real failures and near matches still reach PostHog or the fallback ticket", async () => {
  for (const captured of [true, false]) {
    for (const message of ["Provider unavailable", `${policy.SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE} Unexpected database failure`]) {
      const { reportError, calls } = reporter({ captured });
      await reportError({ message, source: "handled" });
      assert.equal(calls.captures[0].message, message);
      assert.equal(calls.tickets.length, captured ? 0 : 1);
    }
  }
});
