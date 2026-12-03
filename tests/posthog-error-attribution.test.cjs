const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

function environment(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
}

function serverCapture(t) {
  environment(t, {
    VERCEL_ENV: "production", POSTHOG_SERVER_PROJECT_TOKEN: "test-project-token",
    POSTHOG_ERROR_EVENT_SECRET: "test-event-secret", VERCEL_GIT_COMMIT_SHA: "a".repeat(40),
    NEXT_PUBLIC_APP_URL: "https://app.hypertask.ai",
  });
  let captured;
  const { capturePostHogExceptionOnServer } = load("src/lib/telemetry/posthogErrorTracking.server.ts", {
    "posthog-node": { PostHog: class { async captureExceptionImmediate(...args) { captured = args; } } },
  });
  return async (fields = {}) => {
    assert.equal(await capturePostHogExceptionOnServer({ message: "Startup failed", source: "server", ...fields }), true);
    assert.ok(captured);
    return { error: captured[0], distinctId: captured[1], properties: captured[2] };
  };
}

test("server exceptions identify affected users, teams and recorded guest sessions", async (t) => {
  const capture = serverCapture(t);
  const event = await capture({ userId: 123, teamId: 15, sessionId: "019abc-guest_session" });
  assert.equal(event.distinctId, "123");
  assert.equal(event.properties.ht_team_id, "15");
  assert.equal(event.properties.$session_id, "019abc-guest_session");
  const legacy = await capture({ extra: { user_id: "456", team_id: "team-a", sessionId: "guest-2" } });
  assert.equal(legacy.distinctId, "456");
  assert.equal(legacy.properties.ht_team_id, "team-a");
  assert.equal(legacy.properties.$session_id, "guest-2");
  const preferred = await capture({ userId: "123", teamId: "15", sessionId: "guest-1", extra: { userId: 999, teamId: 999, sessionId: "guest-2" } });
  assert.equal(preferred.distinctId, "123");
  assert.equal(preferred.properties.ht_team_id, "15");
  assert.equal(preferred.properties.$session_id, "guest-1");
  const fallback = await capture({ userId: " ", extra: { userId: 789, teamId: 42 } });
  assert.equal(fallback.distinctId, "789");
  assert.equal(fallback.properties.ht_team_id, "42");
});

test("client and handled reports cannot spoof PostHog attribution", async (t) => {
  const capture = serverCapture(t);
  for (const source of ["client", "handled"]) {
    for (const fields of [
      { userId: 123, teamId: 15, sessionId: "victim-session" },
      { extra: { userId: 123, teamId: 15, sessionId: "victim-session" } },
      { extra: { user_id: "123", team_id: "15", sessionId: "victim-session" } },
      { userId: 123, teamId: 15, sessionId: "victim-session", extra: { distinct_id: "456", ht_team_id: "16", $session_id: "other-session" } },
    ]) {
      const event = await capture({ source, ...fields });
      assert.equal(event.distinctId, "hypertask-app");
      for (const key of ["ht_team_id", "$session_id", "distinct_id", "userId", "user_id", "teamId", "team_id", "sessionId"]) {
        assert.equal(Object.hasOwn(event.properties, key), false, `${source}: ${key}`);
      }
    }
  }
});

test("anonymous and invalid attribution stays anonymous without unsafe session properties", async (t) => {
  const capture = serverCapture(t);
  for (const id of [undefined, null, "", "   ", 0, -1, 1.5, Infinity, NaN, true]) {
    const event = await capture({ userId: id, teamId: id });
    assert.equal(event.distinctId, "hypertask-app");
    assert.equal(Object.hasOwn(event.properties, "ht_team_id"), false);
  }
  for (const sessionId of [undefined, null, "", " ", "private@example.test", "token=value", "a".repeat(129), 123]) {
    assert.equal(Object.hasOwn((await capture({ sessionId })).properties, "$session_id"), false);
  }
  assert.equal((await capture({ sessionId: "a".repeat(128) })).properties.$session_id, "a".repeat(128));
});

test("attribution preserves redaction, URL sanitation and the signed error contract", async (t) => {
  const capture = serverCapture(t);
  const event = await capture({ userId: 123, message: "Failed for private@example.test", stack: "Error: Bearer private-token", url: "https://app.hypertask.ai/project?secret=hidden", extra: { route: "/api/errors", password: "hidden" } });
  assert.equal(event.error.message, "Failed for [redacted]");
  assert.equal(event.error.stack, "Error: Bearer [redacted]");
  assert.equal(event.properties.ht_url, "https://app.hypertask.ai/project");
  assert.equal(event.properties.ht_route, "/api/errors");
  assert.equal(JSON.stringify(event).includes("hidden"), false);
  const { postHogErrorEventSignature } = load("src/lib/telemetry/posthogErrorAlert.ts");
  const p = event.properties;
  assert.equal(p.ht_event_signature, postHogErrorEventSignature({ source: "server", environment: "production", release: "a".repeat(40), fingerprint: p.ht_fingerprint, eventId: p.ht_event_nonce, timestamp: p.ht_occurred_at, name: event.error.name, message: event.error.message }, "test-event-secret").toString("hex"));
});

test("startup exception buffer holds five copied exceptions until identity is ready", () => {
  const { createStartupExceptionBuffer } = load("src/lib/analytics/posthogBeforeSend.ts");
  const buffer = createStartupExceptionBuffer();
  for (const name of ["$pageview", "$identify", "$web_vitals", "signup_page_viewed"]) {
    assert.equal(buffer.beforeSend({ event: name, properties: {} }, false), null);
  }
  assert.equal(buffer.beforeSend(null, false), null);
  const staleIdentity = {
    distinct_id: "previous-account", $user_id: "previous-account", $device_id: "old-device",
    $is_identified: true, $session_id: "old-session", $window_id: "old-window",
    $groups: { team: "previous-team" }, $anon_distinct_id: "old-anonymous-id",
  };
  for (let index = 0; index < 7; index++) {
    const properties = Object.freeze({ ...staleIdentity, message: `Crash ${index}` });
    assert.equal(buffer.beforeSend({ event: "$exception", properties }, false), null);
    assert.deepEqual(properties, { ...staleIdentity, message: `Crash ${index}` });
  }
  assert.deepEqual(buffer.drain(), Array.from({ length: 5 }, (_, index) => ({ message: `Crash ${index}` })));
  assert.deepEqual(buffer.drain(), []);
  const readyEvent = { event: "$exception", properties: { message: "Ready crash" } };
  assert.equal(buffer.beforeSend(readyEvent, true), readyEvent);
  const pageview = { event: "$pageview", properties: {} };
  assert.equal(buffer.beforeSend(pageview, true), pageview);
  assert.deepEqual(buffer.drain(), []);
  const smaller = createStartupExceptionBuffer(1);
  smaller.beforeSend(readyEvent, false);
  smaller.beforeSend(readyEvent, false);
  assert.deepEqual(smaller.drain(), [readyEvent.properties]);
});

async function browserConfig(t, authenticatedUserId = 123) {
  environment(t, { NEXT_PUBLIC_POSTHOG_KEY: "test-project-token" });
  const effects = [];
  let initialize, config;
  const globals = {
    window: { location: { href: "https://app.hypertask.ai/login", pathname: "/login" }, addEventListener() {}, removeEventListener() {} },
    document: { title: "Login" },
    setTimeout: (callback) => { initialize = callback; return 1; }, clearTimeout() {},
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; });
  }
  const recording = [], captures = [], lifecycle = [];
  let distinctId = "previous-account", sessionId = "previous-session";
  const posthog = {
    init: (_, options) => { config = options; },
    get_property: (key) => key === "$user_id" ? "previous-account" : "identified",
    reset: () => { lifecycle.push("reset"); distinctId = "fresh-device"; sessionId = "fresh-session"; },
    stopSessionRecording() {}, startSessionRecording: () => recording.push("started"),
    set_config: (options) => recording.push(options.disable_session_recording),
    identify: (id) => { lifecycle.push("identify"); distinctId = id; },
    capture: (event, properties) => {
      lifecycle.push("capture");
      const result = config.before_send({ event, properties: { distinct_id: distinctId, $session_id: sessionId, ...properties } });
      if (result) captures.push(result);
    },
  };
  const { default: Analytics } = load("src/components/Analytics/PostHogAnalytics.tsx", {
    react: { useRef: (current) => ({ current }), useCallback: (fn) => fn, useEffect: (fn) => effects.push(fn), useLayoutEffect: (fn) => effects.push(fn) },
    "next/navigation": { usePathname: () => "/login" },
    "@/lib/cookieConsent": { getCookieConsent: () => "all", onCookieConsentChange: () => () => {} },
    "@/lib/analytics/productPerformance": { installProductPerformanceSink: () => () => {} },
    "@/lib/analytics/appWebVitals": { shouldInstallAuthenticatedProjectWebVitals: () => false },
    "@/lib/analytics/browserCapture": { installBrowserCaptureSink: () => () => {} },
    "@/hooks/useFlag": { useFlag: () => false },
    "posthog-js/dist/module.slim": { default: posthog }, "posthog-js/dist/extension-bundles": {},
  });
  Analytics({ authenticatedUserId, authenticatedIsGuest: false, trackingPersistence: "localStorage+cookie" });
  effects.forEach((effect) => effect());
  initialize();
  await new Promise(setImmediate);
  assert.ok(config);
  return { config, ready: () => config.loaded(posthog), recording, captures, lifecycle };
}

test("real before_send buffers filtered startup exceptions and replays after reconciling identity", async (t) => {
  const { config, ready, recording, captures, lifecycle } = await browserConfig(t);
  const crash = { event: "$exception", properties: { distinct_id: "previous-account", $session_id: "previous-session", $exception_list: [{ type: "TypeError", value: "Cannot read properties of undefined" }] } };
  assert.equal(config.before_send(crash), null);
  for (const name of ["$pageview", "$identify", "$web_vitals", "signup_page_viewed"]) {
    assert.equal(config.before_send({ event: name, properties: {} }), null);
  }
  for (const [type, value] of [["Error", "window.ethereum is undefined"], ["AxiosError", "Network Error"], ["ChunkLoadError", "Loading chunk 123 failed."], ["Error", "ResizeObserver loop completed with undelivered notifications."]]) {
    const noise = { event: "$exception", properties: { $exception_list: [{ type, value }] } };
    assert.equal(config.before_send(noise), null);
    assert.equal(config.before_send({ ...noise, properties: { $exception_list: [...noise.properties.$exception_list, ...crash.properties.$exception_list] } }), null);
  }
  assert.equal(config.before_send(null), null);
  assert.equal(config.disable_session_recording, true);
  assert.deepEqual(captures, []);
  assert.deepEqual(lifecycle, []);
  ready();
  assert.deepEqual(lifecycle, ["reset", "identify", ...Array(5).fill("capture")]);
  assert.equal(captures.length, 5);
  for (const event of captures) {
    assert.equal(event.event, "$exception");
    assert.equal(event.properties.distinct_id, "123");
    assert.equal(event.properties.$session_id, "fresh-session");
    assert.ok(event.properties.$exception_list.some((entry) => entry.type === "TypeError"));
  }
  assert.deepEqual(captures[0].properties.$exception_list, crash.properties.$exception_list);
  assert.equal(config.before_send(crash), crash);
  const pageview = { event: "$pageview", properties: {} };
  assert.equal(config.before_send(pageview), pageview);
  assert.deepEqual(recording, [true]);
});

test("startup exceptions cannot retain a previous account when the current visitor is anonymous", async (t) => {
  const { config, ready, captures, lifecycle, recording } = await browserConfig(t, null);
  assert.equal(config.before_send({ event: "$exception", properties: { distinct_id: "previous-account", $session_id: "previous-session", message: "Crash" } }), null);
  ready();
  assert.deepEqual(lifecycle, ["reset", "capture"]);
  assert.deepEqual(captures, [{ event: "$exception", properties: { distinct_id: "fresh-device", $session_id: "fresh-session", message: "Crash" } }]);
  assert.deepEqual(recording, [true]);
});

test("anonymous error intake rejects top-level attribution and server sources", async () => {
  const reports = [];
  const { POST } = load("src/app/api/errors/route.ts", {
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/lib/redis": { getRedis: async () => ({ incr: async () => 1, expire: async () => {} }) },
  });
  const request = (fields) => new Request("https://app.hypertask.ai/api/errors", { method: "POST", body: JSON.stringify({ message: "Crash", source: "client", ...fields }) });
  for (const fields of [{ userId: 123 }, { teamId: 15 }, { sessionId: "guest-1" }, { sessionId: "" }, { source: "server" }]) {
    assert.equal((await POST(request(fields))).status, 400);
  }
  assert.equal(reports.length, 0);
  for (const source of ["client", "handled"]) {
    assert.equal((await POST(request({ source }))).status, 204);
    assert.deepEqual(reports.at(-1), { message: "Crash", source });
  }
});

test("PostHog groups reports by fingerprintKey and forwards sanitized breadcrumbs and popup metadata", async (t) => {
  const capture = serverCapture(t);
  const first = await capture({
    message: "Seat billing failed for team team-a: Stripe timeout",
    teamId: "team-a",
    fingerprintKey: "billing:seat-sync",
    extra: {
      action: "update-seats",
      bucket: "bug",
      status: 502,
      code: "STRIPE_TIMEOUT",
      breadcrumbs: "route:/settings/billing > click:button[data-testid=save]",
    },
  });
  const second = await capture({
    message: "Seat billing failed for team team-b: Connection reset",
    teamId: "team-b",
    fingerprintKey: "billing:seat-sync",
  });
  assert.equal(first.properties.$exception_fingerprint, second.properties.$exception_fingerprint);
  assert.equal(first.properties.ht_team_id, "team-a");
  assert.equal(second.properties.ht_team_id, "team-b");
  assert.equal(first.properties.ht_action, "update-seats");
  assert.equal(first.properties.ht_bucket, "bug");
  assert.equal(first.properties.ht_status, 502);
  assert.equal(first.properties.ht_code, "STRIPE_TIMEOUT");
  assert.equal(first.properties.ht_breadcrumbs, "route:/settings/billing > click:button[data-testid=save]");
});
