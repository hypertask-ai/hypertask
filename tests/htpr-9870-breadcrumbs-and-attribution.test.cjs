const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const breadcrumbFile = "src/lib/telemetry/errorBreadcrumbs.ts";
const element = (tagName, attributes = {}, parentElement = null) => ({
  tagName, parentElement, getAttribute: (name) => attributes[name] ?? null,
});

function globals(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; });
  }
}

test("routes mask identifiers and discard query strings and fragments", () => {
  const { maskRoutePath } = load(breadcrumbFile);
  assert.equal(maskRoutePath("/teams/123/550e8400-e29b-41d4-a716-446655440000/HTPR-9870/abcdefghijklmnopqrst?email=private@example.test#secret"), "/teams/:id/:id/:id/:id");
  assert.equal(maskRoutePath("/htpr-9870/A2-42/0123/opaque_token.value=123456"), "/:id/:id/:id/:id");
  assert.equal(maskRoutePath("/project/settings#fragment?query=secret"), "/project/settings");
  assert.equal(maskRoutePath("/settings/abc123"), "/settings/:id");
  assert.equal(maskRoutePath("/agents/alice-smith"), "/agents/:id");
  assert.equal(maskRoutePath("/project/john-doe-board/settings"), "/project/:id/settings");
  assert.equal(maskRoutePath("/settings/billing"), "/settings/billing");
  assert.equal(maskRoutePath("/Settings/BILLING"), "/settings/billing");
  assert.equal(maskRoutePath("/boards/a"), "/boards/:id");
  assert.equal(maskRoutePath("/agents/alice%20smith"), "/agents/:id");
  assert.equal(maskRoutePath(""), "");
  assert.equal(maskRoutePath("/route".repeat(50)).length, 120);
});

test("ClientErrorReporter records masked Next.js pathname transitions without popstate", (t) => {
  const b = load(breadcrumbFile);
  const dependencies = [], cleanups = [];
  let pathname = null, hookIndex = 0;
  globals(t, { window: { addEventListener() {}, removeEventListener() {} } });
  const { default: ClientErrorReporter } = load("src/components/ErrorBoundary/ClientErrorReporter.tsx", {
    react: { useEffect: (effect, deps) => {
      const previous = dependencies[hookIndex];
      dependencies[hookIndex++] = deps;
      if (!previous || deps.some((value, index) => !Object.is(value, previous[index]))) {
        const cleanup = effect();
        if (cleanup) cleanups.push(cleanup);
      }
    } },
    "next/navigation": { usePathname: () => pathname },
    "@/lib/telemetry/errorBreadcrumbs": { ...b, installErrorBreadcrumbs: () => () => {} },
  });
  for (const [nextPathname, expected] of [
    [null, []],
    ["/agents/alice-smith", ["route:/agents/:id"]],
    ["/project/john-doe-board/settings", ["route:/agents/:id", "route:/project/:id/settings"]],
    ["/settings/billing", ["route:/agents/:id", "route:/project/:id/settings", "route:/settings/billing"]],
  ]) {
    pathname = nextPathname;
    hookIndex = 0;
    assert.equal(ClientErrorReporter(), null);
    assert.deepEqual(b.getErrorBreadcrumbs(), expected);
  }
  cleanups.forEach((cleanup) => cleanup());
});

test("interactive descriptors read only structural attributes and bounded ancestors", () => {
  const { describeInteractiveTarget: describe } = load(breadcrumbFile);
  const button = element("BUTTON", { "data-testid": "save-task_1", role: "button" });
  for (const key of ["textContent", "innerText", "value", "aria-label", "title", "placeholder", "href", "name"]) {
    Object.defineProperty(button, key, { get() { throw new Error(`Private field read: ${key}`); } });
  }
  const reads = [];
  button.getAttribute = (name) => {
    reads.push(name);
    assert.ok(["role", "data-testid"].includes(name));
    return name === "role" ? "button" : "save-task_1";
  };
  assert.equal(describe(element("SPAN", {}, button)), "button[data-testid=save-task_1]");
  assert.ok(reads.includes("data-testid"));
  for (const tag of ["button", "a", "form", "input", "select", "textarea"]) {
    assert.equal(describe(element(tag.toUpperCase(), { "data-testid": "private@example.test", href: "mailto:private@example.test", value: "secret" })), tag);
  }
  for (const role of ["button", "link", "menuitem", "tab", "switch", "checkbox"]) {
    assert.equal(describe(element("DIV", { role })), `div[role=${role}]`);
  }
  assert.equal(describe(element("DIV", { role: "private@example.test" })), null);
  assert.equal(describe(element("BUTTON", { "data-testid": "x".repeat(41), role: "link" })), "button[role=link]");
  let nested = button;
  for (let index = 0; index < 4; index++) nested = element("SPAN", {}, nested);
  assert.equal(describe(nested), "button[data-testid=save-task_1]");
  assert.equal(describe(element("SPAN", {}, nested)), null);
  for (const target of [null, undefined, 7, "private@example.test", {}, { tagName: 42, getAttribute: "invalid" }, { get tagName() { throw new Error("inaccessible"); } }]) {
    assert.equal(describe(target), null);
  }
});

test("breadcrumbs retain five normalized actions without consecutive duplicates or shared copies", () => {
  const b = load(breadcrumbFile);
  assert.equal(b.MAX_ERROR_BREADCRUMBS, 5);
  b.recordErrorBreadcrumb(" \n ");
  assert.deepEqual(b.getErrorBreadcrumbs(), []);
  b.recordErrorBreadcrumb(" click:button\n  save ");
  b.recordErrorBreadcrumb("click:button save");
  assert.deepEqual(b.getErrorBreadcrumbs(), ["click:button save"]);
  for (let index = 0; index < 6; index++) b.recordErrorBreadcrumb(`action:${index}`);
  assert.deepEqual(b.getErrorBreadcrumbs(), ["action:1", "action:2", "action:3", "action:4", "action:5"]);
  b.getErrorBreadcrumbs().push("must-not-persist");
  assert.equal(b.formatErrorBreadcrumbs(), "action:1 > action:2 > action:3 > action:4 > action:5");
  b.clearErrorBreadcrumbs();
  for (let index = 0; index < 5; index++) b.recordErrorBreadcrumb(`${index}${"x".repeat(100)}`);
  assert.ok(b.getErrorBreadcrumbs().every((entry) => entry.length === 80));
  assert.ok(b.formatErrorBreadcrumbs().length <= 450);
  b.clearErrorBreadcrumbs();
  assert.deepEqual(b.getErrorBreadcrumbs(), []);
  assert.equal(b.formatErrorBreadcrumbs(), "");
});

test("client reports include breadcrumbs within the intake's ten-key limit and receive 204", async (t) => {
  const b = load(breadcrumbFile);
  const beacons = [];
  globals(t, {
    window: { location: { href: "https://app.hypertask.ai/project?id=15" } },
    navigator: { userAgent: "Mozilla/5.0 Chrome/149.0", sendBeacon: (url, body) => { beacons.push({ url, body }); return true; } },
  });
  const { reportClientError } = load("src/lib/telemetry/reportClientError.ts", { "./errorBreadcrumbs": b });
  const payload = { source: "window.onerror", message: "Save failed", digest: "render-failure", extra: Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`key${index}`, index])) };
  b.recordErrorBreadcrumb("click:button[data-testid=save]");
  reportClientError(payload);
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].url, "/api/errors");
  const body = JSON.parse(await beacons[0].body.text());
  assert.equal(body.extra.breadcrumbs, "click:button[data-testid=save]");
  assert.equal(body.extra.digest, "render-failure");
  assert.equal(body.extra.origin, payload.source);
  assert.equal(Object.keys(body.extra).length, 10);
  assert.equal(Object.hasOwn(body.extra, "key6"), false);
  const reports = [];
  const { POST } = load("src/app/api/errors/route.ts", {
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/lib/redis": { getRedis: async () => ({ incr: async () => 1, expire: async () => {} }) },
  });
  assert.equal((await POST(new Request("https://app.hypertask.ai/api/errors", { method: "POST", body: JSON.stringify(body) }))).status, 204);
  assert.equal(reports[0].extra.breadcrumbs, body.extra.breadcrumbs);
  b.clearErrorBreadcrumbs();
  reportClientError(payload);
  assert.equal(Object.hasOwn(JSON.parse(await beacons[1].body.text()).extra, "breadcrumbs"), false);
});

test("notifyError records its action before reporting without collecting error text", () => {
  const b = load(breadcrumbFile);
  const reports = [];
  const { notifyError } = load("src/lib/errors/userError.ts", {
    "react-hot-toast": { default: { error() {} } },
    "@/lib/telemetry/errorBreadcrumbs": b,
    "@/lib/telemetry/reportClientError": { reportClientError: () => reports.push(b.getErrorBreadcrumbs()) },
  });
  notifyError(new Error("private@example.test"), { action: "save-task", fallback: "Couldn't save", silent: true });
  assert.deepEqual(reports, [["action:save-task"]]);
});

test("PostHog extra fields preserve error metadata but redact breadcrumbs and reject spoofed identity", () => {
  const { safeErrorExtra } = load("src/lib/telemetry/errorSanitization.ts");
  const extra = safeErrorExtra({ action: "save-task", bucket: "bug", status: 500, code: "db_error", breadcrumbs: "route:/settings > private@example.test > token=private-secret", userId: 123, teamId: "victim", sessionId: "victim-session" });
  assert.deepEqual(extra, { ht_action: "save-task", ht_bucket: "bug", ht_status: 500, ht_code: "db_error", ht_breadcrumbs: "route:/settings > [redacted] > token=[redacted]" });
  assert.equal(safeErrorExtra({ breadcrumbs: "x".repeat(600) }).ht_breadcrumbs.length, 500);
});

test("seat billing failures report as server errors and reach PostHog with trusted team attribution", async (t) => {
  for (const [key, value] of Object.entries({ VERCEL_ENV: "production", POSTHOG_SERVER_PROJECT_TOKEN: "test-project-token", POSTHOG_ERROR_EVENT_SECRET: "test-event-secret", VERCEL_GIT_COMMIT_SHA: "a".repeat(40) })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const events = [], reports = [];
  const { capturePostHogExceptionOnServer } = load("src/lib/telemetry/posthogErrorTracking.server.ts", {
    "posthog-node": { PostHog: class { async captureExceptionImmediate(...args) { events.push(args); } } },
  });
  const { syncSeatBillingOnJoin } = load("src/lib/syncSeatBilling.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/subscription": { stripe: {} },
    "@/lib/clearStoredSubscriptionEntitlement": {},
    "@/lib/pendingStripeSubscriptionCancellation": {},
    "@/lib/teamComp": {},
    "@/lib/resolveSeatQuantity": {},
    "@/lib/constants/constants": {},
    "@/lib/stripeSubscriptionSnapshot": {},
    "@/lib/seatBillingLock": {},
    "@/utils/controllers/stripe/webhook/subscriptionEntitlement": {},
    "@/lib/errors/reportError": { reportError: async (report) => { reports.push(report); return capturePostHogExceptionOnServer(report); } },
  });
  const error = new Error("Stripe unavailable");
  const result = await syncSeatBillingOnJoin("team_123", undefined, async () => { throw error; });
  assert.equal(result, "Error");
  assert.deepEqual(reports, [{ message: "Seat billing failed for team team_123: Stripe unavailable", stack: error.stack, source: "server", teamId: "team_123", fingerprintKey: "billing:seat-sync", extra: { stage: "seat-billing" } }]);
  assert.equal(events.length, 1);
  assert.equal(events[0][2].ht_team_id, "team_123");
  assert.equal(events[0][2].ht_source, "server");
  assert.equal(events[0][2].ht_stage, "seat-billing");
  const { errorFingerprint } = load("src/lib/errors/errorFingerprint.ts");
  const secondReport = { message: "Seat billing failed for team team_456: Stripe rate limit", stack: "Error: Stripe rate limit\n    at retrySeatBilling (/app/billing.ts:99:1)", source: "server", teamId: "team_456", fingerprintKey: "billing:seat-sync" };
  assert.equal(await capturePostHogExceptionOnServer(secondReport), true);
  assert.equal(events.length, 2);
  assert.notEqual(events[0][0].message, events[1][0].message);
  assert.deepEqual(events.map((event) => event[2].ht_team_id), ["team_123", "team_456"]);
  const fingerprint = errorFingerprint("category:billing:seat-sync");
  for (const event of events) {
    assert.equal(event[2].$exception_fingerprint, fingerprint);
    assert.equal(event[2].ht_fingerprint, fingerprint);
  }
  assert.equal(await capturePostHogExceptionOnServer({ ...secondReport, fingerprintKey: undefined }), true);
  assert.equal(events[2][2].$exception_fingerprint, errorFingerprint(secondReport.message, secondReport.stack));
  assert.notEqual(events[2][2].$exception_fingerprint, fingerprint);
});
