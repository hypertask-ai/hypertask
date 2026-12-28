const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const fail = (message) => async () => { throw new Error(message); };
const preSend = ["qa-armed", "connection", "nudge-sent", "log-read"];
const postSend = ["log:agent_nudge_email_sent", "set:nudge-sent"];

function deferred() {
  let resolve, reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function recorder(replies) {
  const started = [];
  const run = async (name, fallback = null) => {
    started.push(name);
    return replies[name] ? replies[name]() : fallback;
  };
  return { started, run };
}

function gatesFor(names) {
  const gates = Object.fromEntries(names.map((name) => [name, deferred()]));
  const replies = Object.fromEntries(names.map((name) => [name, () => gates[name].promise]));
  return { gates, replies };
}

function nudge(context, replies = {}, joinedAt = new Date("2026-10-10T00:00:00Z")) {
  const { started, run } = recorder(replies);
  const errors = [];
  context.mock.method(console, "error", (...args) => errors.push(args));
  const user = { id: 7, email: " New@Example.test ", joinedAt };
  const redis = {
    get: (key) => run(key.split(":")[1]),
    set: (key) => run(`set:${key.split(":")[1]}`, "OK"),
    del: (key) => run(`del:${key.split(":")[1]}`),
  };
  const api = loadModule("src/lib/onboarding/emails/agentNudge.ts", {
    "@/lib/auth/requestBaseUrl": { fallbackBaseUrl: () => "https://app.example.test" },
    "@/lib/email/sendEmail": { sendEmail: () => run("send") },
    "@/lib/email/unsubscribe": { unsubscribeHeaders: () => ({}), unsubscribeUrl: () => "https://app.example.test/off" },
    "@/lib/onboarding/agentConnection": { getFirstAgentConnection: () => run("connection") },
    "@/lib/onboarding/installCommands": { MCP_ADD_COMMAND: "connect" },
    "@/lib/prisma": { default: {
      user: { findUnique: async () => user },
      logs: { findFirst: () => run("log-read"), create: ({ data }) => run(`log:${data.log}`) },
    } },
    "@/lib/qstash": { publishJob: () => run("publish") },
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/telemetry/activationAnalytics": { trackActivation: async () => {} },
    "./eligibility": { onboardingEmailSkipReason: () => null, onboardingIdentitySkipReason: () => null },
    "./layout": { renderOnboardingEmail: () => ({ subject: "s", html: "h", text: "t" }) },
  });
  return { started, errors, schedule: () => api.maybeScheduleAgentNudge(7), send: () => api.sendAgentNudgeEmail(7) };
}

test("scheduling starts the QA and scheduled reads together", async (context) => {
  const { gates, replies } = gatesFor(["qa-armed", "nudge-scheduled"]);
  const h = nudge(context, replies);
  const result = h.schedule();
  await flush();
  assert.deepEqual(h.started, ["qa-armed", "nudge-scheduled"]);
  gates["nudge-scheduled"].resolve("scheduled");
  gates["qa-armed"].resolve(null);
  assert.equal(await result, "already_scheduled");
  assert.deepEqual(h.started, ["qa-armed", "nudge-scheduled"]);
});

test("scheduling reports the QA read failure ahead of the scheduled read failure", async (context) => {
  const h = nudge(context, { "qa-armed": fail("armed"), "nudge-scheduled": fail("scheduled") });
  assert.equal(await h.schedule(), "failed");
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0][1].message, "armed");
});

test("sending starts all four checks together and waits for them before the email", async (context) => {
  const { gates, replies } = gatesFor(preSend);
  const h = nudge(context, replies);
  const result = h.send();
  await flush();
  assert.deepEqual(h.started, preSend);
  for (const name of preSend.slice(1)) gates[name].resolve(null);
  await flush();
  assert.deepEqual(h.started, preSend);
  gates["qa-armed"].resolve(null);
  assert.equal(await result, "sent");
  assert.deepEqual(h.started, [...preSend, "set:nudge", "send", ...postSend]);
});

const yes = async () => "yes";
for (const [name, replies, expected] of [
  ["a connection wins over a sent marker", { connection: yes, "nudge-sent": yes, "log-read": yes }, "agent_connected"],
  ["a connection wins over failed sent reads", { connection: yes, "nudge-sent": fail("marker"), "log-read": fail("log") }, "agent_connected"],
  ["a sent marker wins over the early check and a failed log read", { "nudge-sent": yes, "log-read": fail("log") }, "already_sent"],
  ["a sent log wins over the early check", { "log-read": yes }, "already_sent"],
  ["an early nudge is republished", {}, "too_early"],
]) {
  test(`skip order: ${name}`, async (context) => {
    const h = nudge(context, replies, new Date());
    assert.equal(await h.send(), expected);
    const published = expected === "too_early" ? ["publish"] : [];
    assert.deepEqual(h.started, [...preSend, ...published, `log:agent_nudge_email_skipped:${expected}`]);
  });
}

test("check failures surface in the original order", async (context) => {
  const replies = Object.fromEntries(preSend.map((name) => [name, fail(name)]));
  for (const name of preSend) {
    const h = nudge(context, { ...replies });
    await assert.rejects(h.send(), { message: name });
    assert.equal(h.started.includes("send"), false);
    delete replies[name];
  }
});

test("the sent log and sent marker writes start together after the email", async (context) => {
  const { gates, replies } = gatesFor(["send", ...postSend]);
  const h = nudge(context, replies);
  const result = h.send();
  await flush();
  assert.equal(h.started.at(-1), "send");
  gates.send.resolve(null);
  await flush();
  assert.deepEqual(h.started.slice(-2), postSend);
  for (const name of postSend) gates[name].resolve(null);
  assert.equal(await result, "sent");
  assert.deepEqual(h.errors, []);
});

for (const [name, label] of [[postSend[0], "sent audit failed"], [postSend[1], "sent marker failed"]]) {
  test(`${label} still returns sent and keeps the claim`, async (context) => {
    const h = nudge(context, { [name]: fail("write down") });
    assert.equal(await h.send(), "sent");
    assert.deepEqual(h.started.slice(-2), postSend);
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0][0], `[onboarding/agent-nudge] ${label}`);
    assert.equal(h.errors[0][1].message, "write down");
  });
}

function onboarding(context, replies) {
  const { started, run } = recorder(replies);
  context.mock.method(console, "log", () => {});
  context.mock.method(console, "error", () => {});
  const { CompleteOnboardingFirstStep } = loadModule("src/utils/controllers/users/completeOnboardingStep.ts", {
    "@/lib/identity": {}, "@/lib/telemetry/savedWork": {}, "@/utils/helperFunctions/helperFunctions": {},
    "@/lib/configs/general.config": {}, "@/lib/mcp/boards/createBoardFromManifest": {},
    "../projects/create": {}, "../projects/createProjectWithStableName": {}, "../tasks/createTaskCore": {},
    "../assignees/assign": { default: async () => {} },
    "@/utils/controllers/logs/createLog": { default: () => started.push("team-log") },
    "@/lib/planLimits": { isPlanLimitsEnabled: async () => false, isPlanLimitReachedError: () => false },
    "@/lib/stripeCustomerName": { stripeCustomerName: () => "New" },
    "@/lib/subscription": { stripe: { customers: { retrieve: async () => ({ id: "cus_1" }) } } },
    "@/lib/prisma": { default: {
      googleAccount: { findFirst: async () => ({ id: "account-1", stripe_customer_id: "cus_1" }) },
      team: { create: async () => ({ id: "team-1", title: "Team" }) },
      team_Activity: { create: ({ data }) => run(`team:${data.teamId}`) },
      user_Activity: { update: ({ where }) => run(`user:${where.userId}`) },
    } },
  });
  const complete = () => CompleteOnboardingFirstStep({ id: 7 }, "Team", "Board", "Just me", "Founder", { createInitialBoard: false });
  return { started, complete };
}

test("onboarding starts the team and user activity writes together", async (context) => {
  const { gates, replies } = gatesFor(["team:team-1", "user:7"]);
  const h = onboarding(context, replies);
  const result = h.complete();
  await flush();
  assert.deepEqual(h.started, ["team:team-1", "user:7"]);
  for (const gate of Object.values(gates)) gate.resolve(null);
  assert.deepEqual(await result, { Project: null, Team: { id: "team-1", title: "Team" } });
  assert.deepEqual(h.started, ["team:team-1", "user:7", "team-log"]);
});

test("onboarding reports the team activity failure first", async (context) => {
  const h = onboarding(context, { "team:team-1": fail("team"), "user:7": fail("user") });
  await assert.rejects(h.complete(), { message: "team" });
  assert.deepEqual(h.started, ["team:team-1", "user:7"]);
});
