const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");

const RESULT = { url: "/report/15/status-update", headline: "Board is moving", title: "Status update — 2026-10-30" };

function request(body) {
  return { json: async () => body };
}

class BoardNotFound extends Error {}
class Disabled extends Error {}
class GenerationFailed extends Error {
  constructor(message, cause) {
    super(message);
    this.cause = cause;
  }
}

function world({ authed = true, result = RESULT, throwError = null, args = [] } = {}) {
  const crashes = [];
  const { POST } = load("src/lib/mcp/operations/reports/status-update/operation.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/auth": {
      validateMcpAuth: async () => (authed ? { user: { id: 6 }, agentId: null, teamScope: null } : null),
      checkMcpRateLimit: async () => null,
    },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => crashes.push(error) },
    "@/lib/flags": { isFeatureEnabled: async () => true },
    "@/utils/controllers/reports/statusUpdate": {
      generateStatusUpdateReport: async (input) => {
        args.push(input);
        if (throwError === "board") throw new BoardNotFound("Board not found");
        if (throwError === "disabled") throw new Disabled("Status updates are turned off for this team");
        if (throwError === "generation") throw new GenerationFailed("Could not generate the status update", new Error("model call failed"));
        return result;
      },
      StatusUpdateBoardNotFoundError: BoardNotFound,
      StatusUpdatesDisabledError: Disabled,
      StatusUpdateGenerationError: GenerationFailed,
    },
  });
  return { POST, args, crashes };
}

test("the agent door drafts the status update and saves it", async () => {
  const { POST, args } = world();
  const response = await POST(request({ project_id: 15, range: "7d" }));
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { success: true, ...RESULT });
  assert.deepEqual(args, [{
    projectId: 15,
    userId: 6,
    actingAgentId: null,
    teamScope: null,
    range: "7d",
  }]);
});

test("a status update request without a range lets the report pick its own window", async () => {
  const { POST, args } = world();
  await POST(request({ project_id: 15 }));
  assert.equal(args[0].range, null);
});

test("an unsigned request is refused", async () => {
  const { POST } = world({ authed: false });
  const response = await POST(request({ project_id: 15 }));
  assert.equal(response.status, 401);
});

test("a missing project_id is a field error, not a draft", async () => {
  const { POST, args } = world();
  const response = await POST(request({}));
  assert.equal(response.status, 400);
  assert.equal(response.body.code, "missing_field");
  assert.equal(response.body.field, "project_id");
  assert.deepEqual(args, []);
});

test("a board the caller cannot see is refused as not found", async () => {
  const { POST } = world({ throwError: "board" });
  const response = await POST(request({ project_id: 99 }));
  assert.equal(response.status, 404);
  assert.equal(response.body.error, "Board not found");
});

test("a team with status updates turned off gets a plain refusal", async () => {
  const { POST } = world({ throwError: "disabled" });
  const response = await POST(request({ project_id: 15 }));
  assert.equal(response.status, 400);
  assert.equal(response.body.error, "Status updates are turned off for this team");
});

test("a model failure is a 502 that reports the real cause", async () => {
  const { POST, crashes } = world({ throwError: "generation" });
  const response = await POST(request({ project_id: 15 }));
  assert.equal(response.status, 502);
  assert.equal(response.body.error, "Could not generate the status update");
  assert.equal(crashes.length, 1);
  assert.equal(crashes[0].message, "model call failed");
});
