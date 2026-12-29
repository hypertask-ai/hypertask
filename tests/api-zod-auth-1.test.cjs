const assert = require("node:assert/strict");
const test = require("node:test");

const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const SITE = "https://app.hypertask.ai";
const post = (url, body, origin = SITE) =>
  new Request(`${SITE}${url}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

function signupContext() {
  const calls = [];
  const { POST } = loadModule("src/app/api/auth/signup-context/route.ts", {
    "@/lib/auth/signupAttributionContext": {
      createSignupContext: async (input) => {
        calls.push(input);
        return "ctx-1";
      },
      SIGNUP_CONTEXT_COOKIE: "ht_signup_ctx",
      signupContextCookieOptions: { httpOnly: true, path: "/" },
    },
  });
  return {
    post: (body, origin) => POST(post("/api/auth/signup-context", body, origin)),
    calls,
  };
}

test("signup-context rejects a bad origin before reading the body", async () => {
  const route = signupContext();
  assert.equal((await route.post("{not json", "https://evil.test")).status, 403);
  assert.deepEqual(route.calls, []);
});

test("signup-context answers 400 for a body that is not an object", async () => {
  const route = signupContext();
  for (const body of ["{not json", "just a string", null]) {
    assert.equal((await route.post(body)).status, 400, `body ${JSON.stringify(body)}`);
  }
  assert.deepEqual(route.calls, []);
});

test("signup-context keeps valid payloads, optional fields and ignored keys", async () => {
  const route = signupContext();
  const response = await route.post({
    consent: "all",
    method: "google",
    email: "person@example.test",
    anonymousId: "anon-browser",
    attribution: { utm_source: "x" },
    ignored: true,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { signupContextId: "ctx-1" });
  assert.equal(route.calls.length, 1);
  assert.equal(route.calls[0].ignored, true);
  assert.equal(route.calls[0].method, "google");
});

function desktopLink({ limited = true, redisDown = false } = {}) {
  const sent = [];
  const counts = new Map();
  const count = (key) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts.get(key);
  };
  const redis = {
    eval: async (_script, _keys, ipKey, identityKey, _window, ipLimit) => {
      if (redisDown) throw new Error("redis unavailable");
      const ipCount = count(ipKey);
      return ipCount > ipLimit ? [-1, ipCount] : [count(identityKey), ipCount];
    },
  };
  const { POST } = loadModule("src/app/api/auth/send-desktop-link/route.ts", {
    "@/lib/auth/requestBaseUrl": { getRequestBaseUrl: () => SITE },
    "@/lib/email/sendEmail": { sendEmail: async (message) => sent.push(message) },
    "@/lib/flags": stubFlags({ "htpr-11130-auth-limits": limited }),
    "@/lib/redis": { getRedis: async () => redis },
  });
  return {
    post: (body, clientIp = "198.51.100.4") => {
      const request = post("/api/auth/send-desktop-link", body);
      if (clientIp) request.headers.set("x-real-ip", clientIp);
      return POST(request);
    },
    sent,
    counts,
  };
}

async function withEmailKey(run) {
  process.env.RESEND_API_KEY = "test-key";
  try {
    await run();
  } finally {
    delete process.env.RESEND_API_KEY;
  }
}

test("send-desktop-link answers 400 instead of 500 for a malformed body", async () => {
  const route = desktopLink();
  for (const body of ["{not json", "just a string", {}, { email: "" }, { email: "not-an-email" }]) {
    const response = await route.post(body);
    assert.equal(response.status, 400, `body ${JSON.stringify(body)}`);
    assert.deepEqual(await response.json(), { success: false, error: "Email is required" });
  }
  assert.deepEqual(route.sent, []);
});

test("send-desktop-link still sends a trimmed valid email", async () => {
  process.env.RESEND_API_KEY = "test-key";
  try {
    const route = desktopLink();
    const response = await route.post({ email: " Person@Example.test " });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, message: "Desktop login instructions sent" });
    assert.deepEqual(route.sent.map((message) => message.to), ["Person@Example.test"]);
  } finally {
    delete process.env.RESEND_API_KEY;
  }
});

test("send-desktop-link stops emailing one address after five requests from any IP", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  await withEmailKey(async () => {
    const route = desktopLink();
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const email = attempt % 2 ? "person@example.test" : "Person@Example.test";
      const response = await route.post({ email }, `198.51.100.${attempt}`);
      assert.equal(response.status, attempt <= 5 ? 200 : 429);
    }
    assert.equal(route.sent.length, 5);
    assert.equal([...route.counts.keys()].some((key) => /example\.test|198\.51/i.test(key)), false);

    t.mock.timers.tick(30 * 60 * 1000);
    assert.equal((await route.post({ email: "person@example.test" })).status, 200);
  });
});

test("send-desktop-link stops one IP after fifty addresses", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  await withEmailKey(async () => {
    const route = desktopLink();
    for (let attempt = 1; attempt <= 51; attempt += 1) {
      const response = await route.post({ email: `person-${attempt}@example.test` });
      assert.equal(response.status, attempt <= 50 ? 200 : 429);
    }
    assert.equal(route.sent.length, 50);
  });
});

test("send-desktop-link sends nothing when the limit cannot be checked", async (t) => {
  t.mock.method(console, "error", () => {});
  await withEmailKey(async () => {
    const outage = desktopLink({ redisDown: true });
    assert.equal((await outage.post({ email: "person@example.test" })).status, 500);
    assert.deepEqual(outage.sent, []);

    const unknownIp = desktopLink();
    assert.equal((await unknownIp.post({ email: "person@example.test" }, null)).status, 503);
    assert.deepEqual(unknownIp.sent, []);
  });
});

test("send-desktop-link keeps the earlier behavior with the flag off", async () => {
  await withEmailKey(async () => {
    const route = desktopLink({ limited: false });
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      assert.equal((await route.post({ email: "person@example.test" }, null)).status, 200);
    }
    assert.equal(route.sent.length, 6);
    assert.equal(route.counts.size, 0);
  });
});

function accountSwitch({ user = { id: 1 }, flag = true } = {}) {
  const state = { users: 0, decisions: [] };
  const { POST } = loadModule("src/app/api/auth/ticket-account-switch/route.ts", {
    "@/lib/auth/serverUser": {
      getServerCookieUser: async () => {
        state.users++;
        return user;
      },
    },
    "@/lib/auth/requestBaseUrl": { getRequestBaseUrl: () => SITE },
    "@/lib/flags": { isFeatureEnabled: async () => flag },
    "@/lib/auth/ticketAccountSwitchRateLimit": {
      claimTicketAccountSwitchAttempt: async () => ({ allowed: true }),
      getTicketAccountSwitchClientIp: () => "203.0.113.4",
    },
    "@/lib/auth/ticketAccountSwitch": {
      accountSwitchDestination: () => null,
      accountSwitchHandoffValid: () => false,
      siblingAccountSwitch: async () => ({ action: "stay" }),
      siblingSessions: async () => [{ userId: 2, sessionToken: "second" }],
      resolveTicketAccountSwitch: async () => ({ action: "stay" }),
      resolveBoardAccountSwitch: async (userId, projectId) => {
        state.decisions.push(projectId);
        return { action: "switch", sessionToken: "second" };
      },
    },
    "@/lib/auth/betterAuth": {
      auth: {
        api: {
          listDeviceSessions: async () => [],
          setActiveSession: async () => {
            throw new Error("board switching must not set the session on the server");
          },
        },
      },
    },
  });
  return { post: (body, origin) => POST(post("/api/auth/ticket-account-switch", body, origin)), state };
}

test("ticket-account-switch keeps a 32-bit project id in the board switch", async () => {
  const route = accountSwitch();
  const response = await route.post({ projectId: 2147483647 });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { action: "switch", sessionToken: "second" });
  assert.deepEqual(route.state.decisions, [2147483647]);
});

test("ticket-account-switch treats an out-of-range or malformed project id as absent", async () => {
  const route = accountSwitch();
  for (const projectId of [2147483648, -1, 4.5, "42", Number.MAX_SAFE_INTEGER]) {
    const response = await route.post({ projectId });
    assert.equal(response.status, 200, `projectId ${projectId}`);
    assert.deepEqual(await response.json(), { action: "stay" }, `projectId ${projectId}`);
  }
  assert.deepEqual(route.state.decisions, []);
});

test("ticket-account-switch keeps the origin check ahead of body parsing and user lookup", async () => {
  const route = accountSwitch();
  const response = await route.post({ projectId: 42 }, "https://evil.test");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { action: "stay" });
  assert.equal(route.state.users, 0);
  assert.deepEqual(route.state.decisions, []);
});

function qaLogin({ configured = true, credentialsMatch = false } = {}) {
  const state = { claimed: 0 };
  const { POST } = loadModule("src/app/api/auth/qa-login/route.ts", {
    "@/lib/flags": { isOwnerOrQaUserId: async () => true },
    "@/lib/prisma": {
      default: { user: { findFirst: async () => null }, project: { findFirst: async () => null } },
    },
    "@/lib/auth/qaLogin": {
      QA_LOGIN_USER_ID: 985,
      isQaLoginConfigured: () => configured,
      getQaLoginConfig: () => ({ email: "qa@example.test", password: "configured-password" }),
      normalizeQaLoginEmail: (value) => value.trim().toLowerCase(),
      qaLoginCredentialsMatch: async () => credentialsMatch,
    },
    "@/lib/auth/qaLoginRateLimit": {
      claimQaLoginAttempt: async () => {
        state.claimed++;
        return { allowed: true };
      },
      getQaLoginClientIp: () => "198.51.100.9",
    },
    "@/lib/auth/session": {
      SESSION_COOKIE: "session",
      SESSION_TTL_SECONDS: 60,
      clearBetterAuthSessionCookies: () => {},
      sessionCookieOptions: () => ({}),
      signSession: () => "signed",
    },
    "@/lib/auth/slimUserCookie": { slimUserForCookie: (user) => user },
    "@/lib/auth/themeCookie": { seedResponseThemeCookie: () => {} },
  });
  return { post: (body) => POST(post("/api/auth/qa-login", body)), state };
}

test("qa-login keeps its 404 guards ahead of body parsing", async () => {
  const route = qaLogin({ configured: false });
  assert.equal((await route.post("{not json")).status, 404);
  assert.equal(route.state.claimed, 0);
});

test("qa-login answers 400 for a missing, malformed or JSON-broken body", async () => {
  const route = qaLogin();
  for (const body of ["{not json", "just a string", {}, { email: 985, password: "x" }, { email: "qa@example.test" }]) {
    const response = await route.post(body);
    assert.equal(response.status, 400, `body ${JSON.stringify(body)}`);
    assert.deepEqual(await response.json(), { success: false, error: "Email and password are required" });
  }
  assert.equal(route.state.claimed, 0);
});

test("qa-login still answers 401 for a well-formed body with wrong credentials", async () => {
  const route = qaLogin();
  const response = await route.post({ email: "qa@example.test", password: "wrong-password" });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { success: false, error: "Invalid email or password" });
  assert.equal(route.state.claimed, 1);
});
