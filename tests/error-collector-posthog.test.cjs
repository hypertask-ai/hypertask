const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const load = () => import(path.join(__dirname, "../.claude/skills/ship/scripts/error-collector/sources/posthog.mjs"));
const exceptions = JSON.stringify([{ type: "Error", value: "Save failed" }]);
const row = (users, breadcrumbs, session, teams) => ["issue", 4, "2026-12-03 09:00:00", "2026-12-03 10:00:00", "production", "browser", exceptions, "https://app.hypertask.ai/project", users, breadcrumbs, session, teams];

test("guest exceptions link the guest replay and count affected users", async () => {
  const { parseExceptions } = await load();
  const [event] = parseExceptions({ results: [row(3, "", "guest-abc", 0)] }, "12345");
  assert.equal(event.ticket, false);
  assert.equal(event.message, "Save failed");
  assert.match(event.stack, /^Users affected: 3$/m);
  assert.match(event.stack, /^Guest replay: https:\/\/eu\.posthog\.com\/project\/12345\/replay\/guest-abc$/m);
  assert.doesNotMatch(event.stack, /Teams affected|Breadcrumbs/);
});

test("signed-in exceptions carry breadcrumbs and teams but never a replay link", async () => {
  const { parseExceptions } = await load();
  const [event] = parseExceptions({ results: [row(1, "route:/project > click:button[data-testid=save]", "", 2)] }, "12345");
  assert.doesNotMatch(event.stack, /Guest replay|\/replay\//);
  assert.match(event.stack, /^Breadcrumbs: route:\/project > click:button\[data-testid=save\]$/m);
  assert.match(event.stack, /^Teams affected: 2$/m);
});

test("unsafe session ids and projects never build a replay link, and old rows still parse", async () => {
  const { parseExceptions } = await load();
  for (const [session, project] of [["../../evil", "12345"], ["a b", "12345"], ["x".repeat(129), "12345"], ["guest?x=1", "12345"], ["guest-abc", "12345/../1"], ["guest-abc", undefined]]) {
    const [event] = parseExceptions({ results: [row(1, "", session, 0)] }, project);
    assert.doesNotMatch(event.stack, /replay/i, `${session} ${project}`);
  }
  const [legacy] = parseExceptions({ results: [row().slice(0, 8)] });
  assert.equal(legacy.stack, "");
  assert.equal(legacy.ts, "2026-12-03T10:00:00.000Z");
});

test("rage-click spikes mask route slugs and skip rows below the threshold", async () => {
  const { parseRageClicks } = await load();
  const events = parseRageClicks({ results: [
    ["/agents/alice-smith?tab=1#x", 14, 3, "2026-12-03 10:00:00"],
    ["/project/board-secret/task/42", 9, 5, "2026-12-03 10:00:00"],
    ["/inbox", 30, 1, "2026-12-03 10:00:00"],
  ] });
  assert.deepEqual(events, [{
    service: "posthog-friction", board: 15, ticket: true,
    message: "Rage-click spike on /agents/:id (3 users)", route: "/agents/:id",
    stack: "Users affected: 3\nRage clicks: 14\nMasked route: /agents/:id",
    ts: "2026-12-03T10:00:00.000Z", count: 14,
  }]);
  assert.throws(() => parseRageClicks({ results: [], hasMore: true }));
});

test("billing failures file tickets with the affected team count", async () => {
  const { parseBillingFailures } = await load();
  const [event] = parseBillingFailures({ results: [["fp-1", 6, "2026-12-03T10:00:00Z", 4, JSON.stringify([{ value: "Stripe seat sync failed" }]), "https://app.hypertask.ai/api/stripe/customer-abc123?x=1"]] });
  assert.equal(event.service, "posthog-billing");
  assert.equal(event.board, 15);
  assert.equal(event.ticket, true);
  assert.equal(event.count, 6);
  assert.equal(event.message, "Billing failure (4 teams): Stripe seat sync failed");
  assert.equal(event.route, "/api/stripe/:id");
  assert.equal(event.stack, "Teams affected: 4\nFailures: 6\nRoute: /api/stripe/:id");
});
