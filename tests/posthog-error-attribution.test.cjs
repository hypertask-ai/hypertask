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

async function browserConfig(t) {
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
  const recording = [];
  const posthog = {
    init: (_, options) => { config = options; }, get_property: () => null,
    stopSessionRecording() {}, startSessionRecording: () => recording.push("started"),
    set_config: (options) => recording.push(options.disable_session_recording), identify() {},
  };
  const { default: Analytics } = load("src/components/Analytics/PostHogAnalytics.tsx", {
    react: { useRef: (current) => ({ current }), useCallback: (fn) => fn, useEffect: (fn) => effects.push(fn), useLayoutEffect: (fn) => effects.push(fn) },
    "next/navigation": { usePathname: () => "/login" },
    "@/lib/cookieConsent": { getCookieConsent: () => "all", onCookieConsentChange: () => () => {} },
    "@/lib/analytics/productPerformance": { installProductPerformanceSink: () => () => {} },
    "@/lib/analytics/appWebVitals": { shouldInstallAuthenticatedProjectWebVitals: () => false },
    "@/lib/analytics/browserCapture": { installBrowserCaptureSink: () => () => {} },
    "posthog-js/dist/module.slim": { default: posthog }, "posthog-js/dist/extension-bundles": {},
  });
  Analytics({ authenticatedUserId: 123, authenticatedIsGuest: false, trackingPersistence: "localStorage+cookie" });
  effects.forEach((effect) => effect());
  initialize();
  await new Promise(setImmediate);
  assert.ok(config);
  return { config, ready: () => config.loaded(posthog), recording };
}

test("real before_send keeps startup exceptions, noise filters, identity gating and signed-in recording off", async (t) => {
  const { config, ready, recording } = await browserConfig(t);
  const crash = { event: "$exception", properties: { $exception_list: [{ type: "TypeError", value: "Cannot read properties of undefined" }] } };
  assert.equal(config.before_send(crash), crash);
  for (const name of ["$pageview", "$identify", "$web_vitals", "signup_page_viewed"]) {
    assert.equal(config.before_send({ event: name, properties: {} }), null);
  }
  for (const [type, value] of [["Error", "window.ethereum is undefined"], ["AxiosError", "Network Error"], ["ChunkLoadError", "Loading chunk 123 failed."], ["Error", "ResizeObserver loop completed with undelivered notifications."]]) {
    const noise = { event: "$exception", properties: { $exception_list: [{ type, value }] } };
    assert.equal(config.before_send(noise), null);
    assert.equal(config.before_send({ ...noise, properties: { $exception_list: [...noise.properties.$exception_list, ...crash.properties.$exception_list] } }).event, "$exception");
  }
  assert.equal(config.before_send(null), null);
  assert.equal(config.disable_session_recording, true);
  ready();
  const pageview = { event: "$pageview", properties: {} };
  assert.equal(config.before_send(pageview), pageview);
  assert.deepEqual(recording, [true]);
});

test("anonymous error intake accepts only bounded safe session IDs", async () => {
  const reports = [];
  const { POST } = load("src/app/api/errors/route.ts", {
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/lib/redis": { getRedis: async () => ({ incr: async () => 1, expire: async () => {} }) },
  });
  const request = (sessionId) => new Request("https://app.hypertask.ai/api/errors", { method: "POST", body: JSON.stringify({ message: "Crash", source: "client", sessionId }) });
  for (const sessionId of [undefined, "guest-1", "a".repeat(128)]) {
    assert.equal((await POST(request(sessionId))).status, 204);
    assert.equal(reports.at(-1).sessionId, sessionId);
  }
  for (const sessionId of ["a".repeat(129), "token=value", ""]) assert.equal((await POST(request(sessionId))).status, 400);
  assert.equal(reports.length, 3);
});
