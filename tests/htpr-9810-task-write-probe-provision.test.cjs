const test = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const yaml = require("js-yaml");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const agentScope = {
  withAgentScopeRequest: (_request, run) => run(),
  prepareAgentScope: async () => {},
  recordAgentBoardScopeMiss: () => {},
};
const user = { id: 2547, email: "health@example.invalid" };
const post = () => new NextRequest("http://localhost/api/ops/task-write-probe", { method: "POST" });

function callsProbeEndpoint(command) {
  return Array.from(command.matchAll(/"(https:\/\/[^"]+)"/g)).some(([, href]) => {
    const target = new URL(href);
    return target.origin === "https://app.hypertask.ai" && target.pathname === "/api/ops/task-write-probe";
  });
}

function provisionHandler(ctx, ensureFixture) {
  const calls = [];
  const { createTaskWriteProbeProvisionHandler } = loadModule("src/lib/mcp/taskWriteProbe/probeHandler.ts", {
    "@/lib/auth/agentScope": agentScope,
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  const POST = createTaskWriteProbeProvisionHandler({
    checkRateLimit: async () => null,
    validateAuth: async () => ctx,
    ensureFixture: async (userId) => {
      calls.push(userId);
      return ensureFixture(userId);
    },
  });
  return { POST, calls };
}

test("provisioning refuses a missing token", async () => {
  const { POST, calls } = provisionHandler(null, async () => ({ id: 42 }));
  const response = await POST(post());
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await response.json()).success, false);
  assert.deepEqual(calls, []);
});

for (const [kind, ctx] of [
  ["agent", { user, agentId: "agent-1", teamScope: null }],
  ["team-scoped", { user, agentId: null, teamScope: { teamId: "team-1", accessBinding: "team" } }],
]) {
  test(`provisioning refuses a ${kind} token without touching the fixture`, async () => {
    const { POST, calls } = provisionHandler(ctx, async () => ({ id: 42 }));
    const response = await POST(post());
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual(await response.json(), {
      success: false,
      error: "Provisioning the task-write probe fixture requires a user token.",
    });
    assert.deepEqual(calls, []);
  });
}

test("a user token provisions its own probe fixture", async () => {
  const { POST, calls } = provisionHandler({ user, agentId: null, teamScope: null }, async () => ({ id: 42 }));
  const response = await POST(post());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), {
    success: true,
    fixture: { taskId: 42, projectName: "ht-task-write-probe-u2547" },
  });
  assert.deepEqual(calls, [2547]);
});

test("a fixture conflict returns 409 with the reason", async () => {
  const { POST, calls } = provisionHandler({ user, agentId: null, teamScope: null }, async () => {
    throw new Error("probe board ht-task-write-probe-u2547 is owned by another account");
  });
  const response = await POST(post());
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), {
    success: false,
    error: "probe board ht-task-write-probe-u2547 is owned by another account",
  });
  assert.deepEqual(calls, [2547]);
});

test("the task-write probe route serves the probe and the provisioning call", async () => {
  const ensured = [];
  const route = loadModule("src/app/api/ops/task-write-probe/route.ts", {
    "@/lib/auth/agentScope": agentScope,
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({ user, agentId: null, teamScope: null }),
    },
    "@/lib/taskCardActions/writeProbe": {
      probeProjectName: (userId) => `ht-task-write-probe-u${userId}`,
      runTaskWriteProbe: async () => ({ status: "healthy", rolledBack: true, lockedTaskId: 42, probeRowId: "p" }),
      ensureTaskWriteProbeFixture: async (userId) => {
        ensured.push(userId);
        return { id: 42 };
      },
    },
  });
  assert.equal(typeof route.GET, "function");
  assert.equal(typeof route.POST, "function");
  assert.equal((await route.POST(post())).status, 200);
  assert.deepEqual(ensured, [2547]);
});

test("prod health probes writes as the health user and can provision its fixture", async () => {
  const workflow = yaml.load(await readFile(".github/workflows/prod-health.yml", "utf8"));
  const check = workflow.jobs.health.steps.find((step) => step.id === "check");
  assert.equal(check.env.PROBE_TOKEN, "${{ secrets.HYPERTASK_HEALTH_USER_TOKEN }}");
  assert.match(check.run, /PROBE_AUTH_TOKEN="\$\{PROBE_TOKEN:-\$MCP_TOKEN\}"/);
  assert.match(
    check.run,
    /-H "Authorization: Bearer \$PROBE_AUTH_TOKEN" \\\n\s+"https:\/\/app\.hypertask\.ai\/api\/ops\/task-write-probe"/,
  );
  assert.match(
    check.run,
    /-H "Authorization: Bearer \$MCP_TOKEN" \\\n\s+"https:\/\/app\.hypertask\.ai\/api\/mcp\/projects\?limit=1"/,
  );

  const provision = workflow.jobs["provision-core-actions"].steps.find(
    (step) => step.name === "Ensure and verify the task-write probe fixture",
  );
  assert.ok(provision, "provision-core-actions has no task-write probe step");
  assert.equal(provision.env.HYPERTASK_MCP_TOKEN, "${{ secrets.HYPERTASK_HEALTH_USER_TOKEN }}");
  const curls = provision.run.split("curl ").slice(1).filter(callsProbeEndpoint);
  assert.equal(curls.length, 2);
  assert.match(curls[0], /-X POST/);
  assert.doesNotMatch(curls[1], /-X POST/);
  assert.match(provision.run, /\.probe\.status/);
  assert.match(provision.run, /\.probe\.rolledBack/);
});
