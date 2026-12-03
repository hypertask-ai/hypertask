const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const load = () => import(path.join(__dirname, "../.claude/skills/ship/scripts/error-collector/sources/posthog.mjs"));
const exceptions = JSON.stringify([{ type: "Error", value: "Save failed" }]);
const row = (users, breadcrumbs, session, teams, source = "browser", count = 4) => ["issue", count, "2026-12-03 09:00:00", "2026-12-03 10:00:00", "production", source, exceptions, "https://app.hypertask.ai/project", users, breadcrumbs, session, teams];
const cap = width => Array.from({ length: 100 }, () => Array(width).fill(1));

test("guest exceptions link the guest replay and count affected users", async () => {
  const { parseExceptions } = await load();
  const [event] = parseExceptions({ results: [row(3, "", "guest-abc", 0)] }, "12345");
  assert.equal(event.ticket, true);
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
  assert.equal(event.ticket, false);
});

test("multi-user client exceptions file tickets; server and low-count exceptions stay summary-only", async () => {
  const { parseExceptions } = await load();
  const ticket = (...args) => parseExceptions({ results: [row(...args)] }, "12345")[0];
  assert.equal(ticket(2, "", "", 0, "handled", 3).ticket, true);
  assert.equal(ticket(2, "", "", 0, "browser", 2).ticket, false);
  assert.equal(ticket(1, "", "", 0, "browser", 9).ticket, false);
  const server = ticket(5, "", "guest-abc", 0, "server", 9);
  assert.equal(server.ticket, false);
  assert.doesNotMatch(server.stack, /Guest replay|\/replay\//);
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
    message: "Rage-click spike on /agents/:id", route: "/agents/:id",
    stack: "Users affected: 3\nRage clicks: 14\nMasked route: /agents/:id",
    ts: "2026-12-03T10:00:00.000Z", count: 14,
  }]);
  assert.throws(() => parseRageClicks({ results: [], hasMore: true }));
  const [few] = parseRageClicks({ results: [["/agents/bob", 14, 9, "2026-12-03 10:00:00"]] });
  assert.equal(few.message, events[0].message);
  assert.throws(() => parseRageClicks({ results: cap(4) }), /PostHog query incomplete/);
});

test("billing failures file one ticket per grouped fingerprint whatever the sample text", async () => {
  const { parseBillingFailures } = await load();
  const failure = (sample, teams) => ["billing:seat-sync", 6, "2026-12-03T10:00:00Z", teams, JSON.stringify([{ value: sample }]), "https://app.hypertask.ai/api/stripe/customer-abc123?x=1"];
  const [event, other] = parseBillingFailures({ results: [failure("Stripe seat sync failed", 4), failure("Card declined for cus_123", 7)] });
  assert.equal(event.service, "posthog-billing");
  assert.equal(event.board, 15);
  assert.equal(event.ticket, true);
  assert.equal(event.count, 6);
  assert.equal(event.message, "Billing failure (billing:seat-sync)");
  assert.equal(other.message, event.message);
  assert.equal(event.route, "/api/stripe/:id");
  assert.equal(event.stack, "Sample: Stripe seat sync failed\nTeams affected: 4\nFailures: 6\nRoute: /api/stripe/:id");
  assert.match(other.stack, /^Sample: Card declined for cus_123$/m);
  assert.equal(parseBillingFailures({ results: [["../<x>", 1, "2026-12-03T10:00:00Z", 0, "", ""]] })[0].message, "Billing failure (x)");
  assert.throws(() => parseBillingFailures({ results: cap(6) }), /PostHog query incomplete/);
});
