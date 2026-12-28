const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const joinedAt = new Date("2026-12-20T00:00:00Z");
const day = (days) => new Date(joinedAt.getTime() + days * 86400000);
const owner = { id: 123, uid: "user-123", email: "owner@example.test", joinedAt };

function harness({ user = owner, boardOwner = owner, capture = async () => {}, findSections = async () => [] } = {}) {
  const reads = [];
  const captures = [];
  const read = (name, result) => async () => { reads.push(name); return result; };
  const prisma = {
    user: { findUnique: read("user", user) },
    project: {
      findMany: read("projects", [{ id: 15, ownerId: 123, seeded: false, createdAt: day(1), teamId: "team-1" }]),
      findUnique: read("board", { id: 15, teamId: "team-1", seeded: false, owner: boardOwner }),
    },
    task: { findMany: read("tasks", [1, 2, 3].map((id) => ({ id, projectId: 15, createdAt: day(1 + id / 24) }))) },
    section: { findMany: () => { reads.push("sections"); return findSections(); } },
  };
  const stubs = {
    "server-only": {},
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": { ...stubFlags(), FEATURE_FLAG_OWNER_USER_ID: 6, FEATURE_FLAG_QA_USER_ID: 985 },
    "./analyticsOccurrences": {
      captureAnalyticsOccurrence: (...args) => { captures.push(args); return capture(...args); },
      serverAnalyticsProperties: (userId, teamId, boardId, eventId, occurredAt) => ({ userId, teamId, boardId, eventId, occurredAt }),
    },
  };
  return { reads, captures, load: (file) => loadModule(file, stubs) };
}

test("activation completion reads the user once and keeps its payload", async () => {
  const { reads, captures, load } = harness();
  await load("src/lib/telemetry/activationCompleted.ts").captureActivationCompleted(123, day(2));
  const activatedAt = day(1 + 3 / 24);
  assert.deepEqual(reads, ["user", "projects", "tasks"]);
  assert.deepEqual(captures, [[123, "activation_completed", "analytics:activation_completed", {
    userId: 123, teamId: "team-1", boardId: 15, eventId: "activation_completed:123", occurredAt: activatedAt,
    account_category: "customer",
    signup_at: joinedAt.toISOString(),
    activated_at: activatedAt.toISOString(),
    hours_since_signup: 27,
    task_count: 3,
    is_seeded: false,
    definition_version: "board_3_tasks_7d_v1",
    activation_task_ids: ["1", "2", "3"],
  }, { scope: "user", occurredAt: activatedAt }]]);
});

test("a direct activation check still reads the user and returns null when missing", async () => {
  const found = harness();
  const activation = await found.load("src/lib/analytics/activationFacts.ts").computeActivationForUser(123);
  assert.deepEqual(activation.signupAt, joinedAt);
  assert.deepEqual(found.reads, ["user", "projects", "tasks"]);
  const missing = harness({ user: null });
  assert.equal(await missing.load("src/lib/analytics/activationFacts.ts").computeActivationForUser(123), null);
  assert.deepEqual(missing.reads, ["user"]);
});

test("board and column captures all start before any finishes", async () => {
  const releases = [];
  let resolveSections;
  const { reads, captures, load } = harness({
    capture: () => new Promise((resolve) => { releases.push(resolve); }),
    findSections: () => new Promise((resolve) => { resolveSections = resolve; }),
  });
  const actor = { userId: 123, agentId: null };
  let settled = false;
  const pending = load("src/lib/telemetry/savedWorkAnalytics.ts").captureBoardCreated(15, "manual", actor, day(1))
    .then(() => { settled = true; });
  await tick();
  assert.deepEqual(reads, ["board", "sections"]);
  assert.deepEqual(captures.map((args) => args[2]), ["analytics:board_created:15"]);
  resolveSections([{ id: 1 }, { id: 2 }, { id: 3 }]);
  await tick();
  assert.deepEqual(captures.slice(1).map(([userId, event, marker, properties]) => [userId, event, marker, properties.creation_method]),
    [1, 2, 3].map((id) => [123, "column_created", `analytics:column_created:${id}`, "default"]));
  releases.slice(0, 3).forEach((release) => release());
  await tick();
  assert.equal(settled, false);
  releases[3]();
  await pending;
});

test("a guest-owned board captures nothing and skips the column read", async () => {
  const { reads, captures, load } = harness({ boardOwner: { ...owner, uid: "guest_1" } });
  await load("src/lib/telemetry/savedWorkAnalytics.ts").captureBoardCreated(15, "manual", { userId: 123 }, day(1));
  assert.deepEqual(reads, ["board"]);
  assert.deepEqual(captures, []);
});
