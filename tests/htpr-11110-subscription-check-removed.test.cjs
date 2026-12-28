const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.join(__dirname, "..");
const CATCH_ALL = "[...notFound]";

test("an anonymous POST to the removed subscription check reaches the 404 catch-all", async () => {
  const { routeExists, routePatterns } = await import("../.claude/skills/maintain-verification-skill/scripts/feature-map-check.mjs");
  const patterns = routePatterns(root);
  const dedicated = patterns.filter(([first]) => first !== CATCH_ALL);

  assert.equal(routeExists("/api/stripe/billing-portal", dedicated), true);
  assert.equal(routeExists("/api/subscription/check", dedicated), false);
  assert.equal(routeExists("/api/subscription/check", patterns), true);

  const { POST } = loadModule(`src/app/api/${CATCH_ALL}/route.ts`);
  const response = await POST(new NextRequest("https://app.hypertask.ai/api/subscription/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ teamId: "3f0c2a52-6a0e-4b0f-9a53-0f3f5a4f7a11" }),
  }));
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.equal(body.code, "not_found");
  assert.equal("subscriptionStatus" in body, false);
});
