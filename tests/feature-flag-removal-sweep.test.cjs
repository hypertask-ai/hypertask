const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createJiti } = require("jiti");
const { NextRequest } = require("next/server");
const { stubModule: stubCached } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const protectedKey = "htpr-6072-shallow-board-switch";
const registeredKey = "htpr-8334-multi-chat-windows";
const removedKey = "htpr-6561-preserve-ai-edited-description-structure";
let dueFlags = [];
let candidates = [];
let filed = [];
let writes = [];
let extraCandidate = null;
let validateWriting;
let existingTasks = [];
let labels = [];
let labelQueries = [];
function removalTitle(key) {
  const ticket = key.match(/^([a-z]+\d*-\d+)(?:-|$)/i)?.[1].toUpperCase();
  return `Remove the safety switch for ${ticket ?? "this released change"}`;
}
function matches(flag, where) {
  if (typeof where.key === "string" && flag.key !== where.key) return false;
  if (where.key?.equals && flag.key !== where.key.equals) return false;
  if (where.key?.in && !where.key.in.includes(flag.key)) return false;
  if (where.key?.notIn?.includes(flag.key)) return false;
  for (const field of ["mode", "keep", "removalTaskId"]) {
    if (field in where && flag[field] !== where[field]) return false;
  }
  if (where.releasedAt instanceof Date) return flag.releasedAt.getTime() === where.releasedAt.getTime();
  if (where.releasedAt) {
    if (flag.releasedAt == null) return false;
    if (where.releasedAt.lte && flag.releasedAt > where.releasedAt.lte) return false;
    return true;
  }
  return true;
}
const prisma = {
  featureFlag: {
    findUnique: async () => { throw new Error("retired countdown must not be read"); },
    updateMany: async ({ where, data }) => {
      assert.deepEqual(Object.keys(data).sort(), ["removalTaskId"]);
      const matched = dueFlags.filter((flag) => matches(flag, where));
      for (const flag of matched) {
        writes.push(flag.key);
        Object.assign(flag, data);
      }
      return { count: matched.length };
    },
    findMany: async ({ where, take }) => {
      candidates = dueFlags.filter((flag) => matches(flag, where)).slice(0, take);
      return extraCandidate ? [...candidates, extraCandidate] : candidates;
    },
  },
  project: { findFirst: async (query) => {
    assert.deepEqual(query.select.section.where, { deleted: false, visibility: true, id: 4389 });
    return { uniqueIdentifier: "HTPR", section: [{ id: 4389, section_title: "Backlog" }] };
  } },
  label: { findFirst: async ({ where }) => {
    labelQueries.push(where);
    return labels.find((label) => label.projectId === where.projectId && label.value === where.value) ?? null;
  } },
  task: { findFirst: async ({ where }) => existingTasks.find((task) =>
    task.status === where.status && where.OR.some((condition) =>
      task.title === condition.title &&
      (!condition.description_ || task.description_?.content.includes(condition.description_.is.content.contains)),
    ),
  ) ?? null },
  $transaction: async (callback) => callback(prisma),
  $queryRaw: async () => [{ acquired: true }],
};
function stubModule(relativePath, exports) {
  stubCached({ after() {} }, relativePath, exports);
}
stubModule("src/lib/prisma.ts", { __esModule: true, default: prisma });
stubModule("src/lib/auth/getSessionUser.ts", { getSessionUser: async () => null });
stubModule("src/utils/controllers/tasks/createTaskCore.ts", {
  createProvisionedTaskCore: async (options) => {
    validateWriting(options.agentId, options, {}, { create: true, houseRules: true });
    filed.push(options);
    return { task: { id: 99 } };
  },
});
const jiti = createJiti(__filename, { interopDefault: true, alias: { "@": path.join(root, "src") } });
const { FEATURE_FLAG_KEYS, RETIRED_FEATURE_FLAG_KEYS, FEATURE_FLAG_ADMIN_URL, FEATURE_FLAG_TICKET_PROJECT_ID } = jiti(path.join(root, "src/lib/flags.ts"));
const { FEATURE_FLAG_REMOVAL_DAYS, PENDING_REMOVAL_TASK_ID } = jiti(path.join(root, "src/lib/flags/removal.ts"));
const { GET } = jiti(path.join(root, "src/app/api/cron/feature-flag-removals/route.ts"));
validateWriting = jiti(path.join(root, "src/lib/agents/writing.ts")).assertAgentWriting;

let previousSecret;
test.beforeEach(() => {
  dueFlags = ["htpr-6193-flag-removal-countdown", "htpr-6653-admin-team-comp", protectedKey, registeredKey].map((key) => ({
    key,
    mode: "EVERYONE",
    keep: false,
    removalTaskId: null,
    releasedAt: new Date(Date.now() - (FEATURE_FLAG_REMOVAL_DAYS + 1) * 24 * 60 * 60 * 1000),
  }));
  candidates = [];
  filed = [];
  writes = [];
  extraCandidate = null;
  existingTasks = [];
  labels = [];
  labelQueries = [];
  previousSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret";
});
test.afterEach(() => {
  if (previousSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = previousSecret;
});

test("the removal sweep skips the legacy shallow-switch flag without blocking other due flags", async () => {
  const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { filed: 1, keys: [registeredKey], failed: [], deferred: 0 });
  assert.deepEqual(candidates.map(({ key }) => key), [registeredKey]);
  assert.deepEqual(filed.map(({ title }) => title), [removalTitle(registeredKey)]);
  assert.equal(filed[0].userId, 6);
  assert.equal(filed[0].sectionId, 4389);
  assert.equal(filed[0].sectionTitle, "Backlog");
  assert.equal(filed[0].agentId, "85b985ac-afe8-41a3-a1ac-d9549a9310c7");
  assert.equal(filed[0].assignees, undefined);
  assert.equal(filed[0].assigneeId, undefined);
});

test("the removal sweep leaves overdue unregistered rows unchanged and tickets a registered flag", async () => {
  assert.ok(FEATURE_FLAG_KEYS.includes(registeredKey));
  assert.ok(!FEATURE_FLAG_KEYS.includes(removedKey));
  const removed = { ...dueFlags[3], key: removedKey };
  const pending = { ...removed, key: "htpr-1234-other", removalTaskId: PENDING_REMOVAL_TASK_ID };
  dueFlags[3].removalTaskId = PENDING_REMOVAL_TASK_ID;
  dueFlags.unshift(removed, pending);
  const before = structuredClone([removed, pending]);
  const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { filed: 1, keys: [registeredKey], failed: [], deferred: 0 });
  assert.deepEqual(candidates.map(({ key }) => key), [registeredKey]);
  assert.deepEqual(filed.map(({ title }) => title), [removalTitle(registeredKey)]);
  assert.deepEqual([removed, pending], before);
  assert.deepEqual(writes, [registeredKey, registeredKey, registeredKey]);
  assert.equal(dueFlags.find(({ key }) => key === registeredKey).removalTaskId, 99);
});

test("bugfix flags are due after 7 days while money and data-deletion stay at 14, and Keep files nothing", async () => {
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  dueFlags = [
    { key: "htpr-8334-multi-chat-windows", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: daysAgo(8) },
    { key: "htpr-9861-internal-comp-anthropic-first", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: daysAgo(8) },
    { key: "htpr-8988-chat-window-layout", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: daysAgo(8) },
    { key: "htpr-7766-chat-shortcuts", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: daysAgo(8) },
    { key: "yper4-651-self-follow-quiet", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: daysAgo(8) },
  ];
  const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    filed: 2,
    keys: ["htpr-8988-chat-window-layout", "yper4-651-self-follow-quiet"],
    failed: [],
    deferred: 0,
  });
  assert.deepEqual(filed.map(({ title }) => title), [
    "Remove the safety switch for HTPR-8988",
    "Remove the safety switch for YPER4-651",
  ]);
  assert.ok(filed.every((ticket) => ticket.description.includes("more than 7 days")));
  assert.ok(filed.every((ticket) => ticket.mode === undefined));
});

test("money and data-deletion flags file after 14 days and a 6 day bugfix does not", async () => {
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const fifteenDaysAgo = daysAgo(15);
  dueFlags = [
    { key: "htpr-8334-multi-chat-windows", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: fifteenDaysAgo },
    { key: "htpr-9861-internal-comp-anthropic-first", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: fifteenDaysAgo },
    { key: "htpr-8988-chat-window-layout", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: daysAgo(6) },
    { key: "htpr-7766-chat-shortcuts", mode: "EVERYONE", keep: false, removalTaskId: null, releasedAt: fifteenDaysAgo },
  ];
  const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).keys, [
    "htpr-7766-chat-shortcuts",
    "htpr-8334-multi-chat-windows",
    "htpr-9861-internal-comp-anthropic-first",
  ]);
  assert.ok(filed.every((ticket) => ticket.description.includes("more than 14 days")));
  assert.equal(filed.some((ticket) => ticket.title.includes("htpr-8988-chat-window-layout")), false);
});

test("a recorded removal ticket is not filed again", async () => {
  dueFlags = [{
    key: "htpr-8988-chat-window-layout",
    mode: "EVERYONE",
    keep: false,
    removalTaskId: 99,
    releasedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
  }];
  const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { filed: 0, failed: [], deferred: 0 });
  assert.deepEqual(filed, []);
});

test("an existing open removal ticket is reused and no second task is created", async () => {
  const original = prisma.task.findFirst;
  prisma.task.findFirst = async () => ({ id: 42 });
  try {
    dueFlags = [{
      key: registeredKey,
      mode: "EVERYONE",
      keep: false,
      removalTaskId: null,
      releasedAt: new Date(Date.now() - (FEATURE_FLAG_REMOVAL_DAYS + 1) * 24 * 60 * 60 * 1000),
    }];
    const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
      headers: { authorization: "Bearer test-cron-secret" },
    }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { filed: 1, keys: [registeredKey], failed: [], deferred: 0 });
    assert.deepEqual(filed, []);
    assert.equal(dueFlags[0].removalTaskId, 42);
  } finally {
    prisma.task.findFirst = original;
  }
});

test("a flag re-released mid-sweep never archives the open removal ticket it reused", async () => {
  const original = prisma.task.findFirst, archived = [];
  prisma.task.update = async ({ where }) => { archived.push(where.id); return {}; };
  prisma.task.findFirst = async () => { dueFlags[0].mode = "OWNER_AND_QA"; return { id: 42 }; };
  try {
    dueFlags = [{ ...dueFlags[3] }];
    const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
      headers: { authorization: "Bearer test-cron-secret" },
    }));
    assert.deepEqual(await response.json(), { filed: 0, keys: [], failed: [], deferred: 0 });
    assert.deepEqual(archived, []);
  } finally {
    prisma.task.findFirst = original;
    delete prisma.task.update;
  }
});

test("the runtime failure key produces a ticket accepted by the real writing rules", async () => {
  const key = "htpr-7766-chat-shortcuts";
  assert.throws(() => validateWriting("agent", {
    title: `Remove feature flag ${key}`,
  }, {}, { houseRules: true }), /Dashed code name/);
  dueFlags = [{ ...dueFlags[3], key }];
  const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  assert.deepEqual(await response.json(), { filed: 1, keys: [key], failed: [], deferred: 0 });
  assert.equal(filed[0].title, "Remove the safety switch for HTPR-7766");
  assert.ok(filed[0].description.includes(`/${key}\"`));
  assert.ok(!filed[0].description.includes(`<code>${key}</code>`));
});

test("legacy titles and new exact switch links reuse only the matching open ticket", async () => {
  const flag = { ...dueFlags[3] };
  for (const legacy of [true, false]) {
    dueFlags = [{ ...flag, removalTaskId: null }];
    const key = dueFlags[0].key;
    existingTasks = [
      { id: 40, title: removalTitle(key), description_: { content: `<a href="${FEATURE_FLAG_ADMIN_URL}/${key}-other">Switch</a>` }, status: "Normal" },
      { id: 41, title: removalTitle(key), description_: { content: `href="${FEATURE_FLAG_ADMIN_URL}/${key}"` }, status: "Archive" },
      { id: 42, title: legacy ? `Remove feature flag ${key}` : removalTitle(key),
        description_: { content: `href="${FEATURE_FLAG_ADMIN_URL}/${key}"` }, status: "Normal" },
    ];
    const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
      headers: { authorization: "Bearer test-cron-secret" },
    }));
    assert.deepEqual(await response.json(), { filed: 1, keys: [key], failed: [], deferred: 0 });
    assert.equal(dueFlags[0].removalTaskId, 42);
    assert.deepEqual(filed, []);
  }
});

test("the conditional claim rejects an unregistered key returned in the candidate list", async () => {
  const removed = { ...dueFlags[3], key: removedKey };
  dueFlags.unshift(removed);
  extraCandidate = removed;
  const before = structuredClone(removed);
  const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { filed: 1, keys: [registeredKey], failed: [], deferred: 0 });
  assert.deepEqual(filed.map(({ title }) => title), [removalTitle(registeredKey)]);
  assert.deepEqual(removed, before);
  assert.deepEqual(writes, [registeredKey, registeredKey]);
});

test("44 eligible flags file the 10 oldest and the rest stay eligible next run", async () => {
  const retired = new Set(RETIRED_FEATURE_FLAG_KEYS);
  const keys = FEATURE_FLAG_KEYS.filter((key) => !retired.has(key)).slice(0, 44);
  assert.equal(keys.length, 44);
  const start = Date.UTC(2026, 0, 1);
  dueFlags = keys.map((key, index) => ({
    key,
    mode: "EVERYONE",
    keep: false,
    removalTaskId: null,
    releasedAt: new Date(start + index * 60 * 60 * 1000),
  }));
  const call = () => GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  const first = await (await call()).json();
  const oldest = keys.slice(0, 10);
  assert.deepEqual(first, { filed: 10, keys: oldest, failed: [], deferred: 34 });
  const second = await (await call()).json();
  const next = keys.slice(10, 20);
  assert.deepEqual(second, { filed: 10, keys: next, failed: [], deferred: 24 });
  assert.equal(next.some((key) => oldest.includes(key)), false);
  assert.deepEqual(
    filed.map(({ title }) => title),
    [...oldest, ...next].map(removalTitle),
  );
  assert.deepEqual(new Set(filed.map(({ description }) => description)).size, 20);
});

test("a filed safety-switch ticket asks for the Refactor label and carries it, never Bug", async () => {
  labels = [
    { id: 4242, projectId: FEATURE_FLAG_TICKET_PROJECT_ID, value: "Refactor" },
    { id: 4343, projectId: FEATURE_FLAG_TICKET_PROJECT_ID, value: "Bug" },
  ];
  const response = await GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { filed: 1, keys: [registeredKey], failed: [], deferred: 0 });
  assert.equal(labelQueries.length, 1);
  assert.equal(labelQueries[0].value, "Refactor");
  assert.notEqual(labelQueries[0].value, "Bug");
  assert.equal(labelQueries[0].projectId, FEATURE_FLAG_TICKET_PROJECT_ID);
  assert.deepEqual(filed.map(({ labelIds }) => labelIds), [[4242]]);
});
