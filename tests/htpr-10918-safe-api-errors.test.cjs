const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const ORIGIN = "https://app.hypertask.ai";

const proxy = loadModule("src/proxy.ts", {
  "./utils/edgeHelpers": { isValidUser: () => ({ isValid: false, user: null }) },
  "./utils/serverActions": { isMobileDevice: () => false },
  "./utils/helperFunctions/helperFunctions": { canAccessTrialPage: () => true },
  "@/lib/auth/sessionEdge": { verifySessionEdge: async () => null },
  "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
  "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "none" }) },
  "@/lib/telemetry/signupAnalytics": { recordServerCapture: () => {} },
}).default;

const send = (method, pathname) => proxy(new NextRequest(`${ORIGIN}${pathname}`, { method }));

test("an unknown API path answers 404 Problem Details for every method", async () => {
  const route = loadModule("src/app/api/[...notFound]/route.ts");
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    const response = await route[method](new NextRequest(`${ORIGIN}/api/nope`, { method }));
    assert.equal(response.status, 404, method);
    assert.equal(response.headers.get("content-type"), "application/problem+json");
    assert.deepEqual(await response.json(), {
      success: false,
      error: "API endpoint not found",
      code: "not_found",
      type: "about:blank",
      title: "Not Found",
      status: 404,
      detail: "API endpoint not found",
      instance: "/api/nope",
    });
  }
});

for (const [pathname, refused, accepted, allow] of [
  ["/api/feedback", "PUT", ["POST", "OPTIONS"], "OPTIONS, POST"],
  ["/api/flags", "PUT", ["GET", "HEAD", "OPTIONS"], "GET, HEAD, OPTIONS"],
  ["/api/version", "PATCH", ["GET", "HEAD", "OPTIONS"], "GET, HEAD, OPTIONS"],
  ["/api/projects/delete", "PUT", ["POST"], "POST"],
  ["/api/tasks/create", "PATCH", ["POST"], "POST"],
]) {
  test(`${refused} ${pathname} answers 405 Problem Details and supported methods pass through`, async () => {
    const response = await send(refused, pathname);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("content-type"), "application/problem+json");
    assert.equal(response.headers.get("allow"), allow);
    const body = await response.json();
    assert.equal(body.code, "method_not_allowed");
    assert.equal(body.status, 405);
    assert.equal(body.instance, pathname);
    for (const method of accepted) {
      assert.equal((await send(method, pathname)).headers.get("x-middleware-next"), "1", `${method} ${pathname}`);
    }
  });
}

const RAW_ERROR_REPLIES = [
  /\.json\(\s*error\b/,
  /[{,]\s*error\s*\}\s*(?:\)|,\s*\{\s*status:\s*500)/,
  /\.json\(\s*\{[^{}]*:\s*error\s*[,}]/,
  /error\.message\s*\|\|/,
  /error instanceof Error \? error\.message/,
];

test("fixed routes never put a raw caught error in a reply", () => {
  const files = [
    "src/app/api/agent-chat/[sessionId]/messages/route.ts",
    "src/app/api/agent-chat/[sessionId]/participant/route.ts",
    "src/app/api/agent-chat/[sessionId]/proposals/[proposalId]/route.ts",
    "src/app/api/agent-chat/[sessionId]/route.ts",
    "src/app/api/agent-rooms/[roomId]/messages/route.ts",
    "src/app/api/agent-rooms/[roomId]/route.ts",
    "src/app/api/ai-chat/add-message/route.ts",
    "src/app/api/ai-chat/create-session/route.ts",
    "src/app/api/mcp/admin/team-gateway-keys/route.ts",
    "src/app/api/tours/update/route.ts",
    "src/app/api/trash/getTrashByProjectId/route.ts",
    "src/app/api/users/reset-trial/route.ts",
    "src/app/api/users/search/route.ts",
    "src/pages/api/activity/addLastActiveAt.ts",
    "src/pages/api/admin/announcements/updateAnnouncement.ts",
    "src/pages/api/admin/postAnnouncement.ts",
    "src/pages/api/urls/addIntoTask.ts",
    "src/pages/api/urls/addIntoTaskDesc.ts",
    "src/pages/api/users/completeOnboardingStep1.ts",
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), "utf8").replace(/^\s*console\..*$/gm, "");
    for (const pattern of RAW_ERROR_REPLIES) assert.doesNotMatch(source, pattern, file);
  }
});
