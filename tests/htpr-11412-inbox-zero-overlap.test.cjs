const assert = require("node:assert/strict");
const test = require("node:test");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const rules = { threshold: 7, categories: { read: true }, keep: { unread: true } };
const safeUpdates = { taskIds: [1], agentOnly: false };
const notifications = [{ id: 11 }, { id: 12 }];
const doneTitles = new Map([[15, new Set(["Done"])]]);
const candidates = [
  { key: "task:1", notificationIds: [11], item: { id: "task:1" } },
  { key: "task:2", notificationIds: [12], item: { id: "task:2" } },
];

function inboxZeroRoute(name, flag) {
  const started = [];
  const contextReads = [];
  const evaluations = [];
  const gates = Object.fromEntries(["flag", "triage", "titles"].map((key) => [key, Promise.withResolvers()]));
  const gated = (key) => () => {
    started.push(key);
    return gates[key].promise;
  };
  const route = loadModule(`src/app/api/notifications/inbox-zero/${name}/route.ts`, {
    "@/lib/flags": stubFlags({ "htpr-9045-jev-inbox-triage": flag ?? gated("flag") }),
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 9 }) },
    "@/lib/prisma": { default: {} },
    "@/lib/realtime/server": { broadcastInboxChange: async () => {}, socketIdFromHeader: () => undefined },
    "@/lib/ai/jevInboxTriageRun": { jevInboxTriage: gated("triage") },
    "@/utils/controllers/notifications/inboxZero": {
      parseInboxZeroRules: (value) => value,
      withoutJevTriage: (value) => ({ ...value, withoutJev: true }),
      jevTriageCandidates: () => candidates,
      loadActiveInboxZeroNotifications: async (_userId, _db, _principal, includeContext) => {
        started.push("notifications");
        contextReads.push(includeContext);
        return notifications;
      },
      loadInboxZeroDoneTitlesByProject: gated("titles"),
      evaluateInboxZero: (_rows, _userId, evaluated, _now, titles) => {
        evaluations.push({ rules: evaluated, titles });
        return { notificationIds: [11], totalToArchive: 1 };
      },
    },
  });
  const post = (body) => route.POST({ headers: new Headers(), json: async () => body });
  return { started, contextReads, evaluations, gates, post };
}

test("preview loads done titles while AI triage is still running", async () => {
  const { post, started, gates, evaluations } = inboxZeroRoute("preview", true);
  const pending = post(rules);
  await tick();
  assert.deepEqual(started.toSorted(), ["notifications", "titles", "triage"]);
  gates.titles.resolve(doneTitles);
  await tick();
  assert.deepEqual(evaluations, []);
  gates.triage.resolve({ noiseIds: ["task:2"] });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { totalToArchive: 1 });
  assert.deepEqual(evaluations, [{ rules: { ...rules, jevNotificationIds: [12] }, titles: doneTitles }]);
});

for (const titlesFail of [true, false]) {
  test(`preview surfaces the triage failure when done titles ${titlesFail ? "fail first" : "load"}`, async () => {
    const { post, gates, evaluations } = inboxZeroRoute("preview", true);
    const triageDown = new Error("triage down");
    const rejected = assert.rejects(post(rules), triageDown);
    await tick();
    if (titlesFail) gates.titles.reject(new Error("titles down"));
    else gates.titles.resolve(doneTitles);
    await tick();
    gates.triage.reject(triageDown);
    await rejected;
    await tick();
    assert.deepEqual(evaluations, []);
  });
}

test("preview surfaces a done titles failure after triage succeeds", async () => {
  const { post, gates, evaluations } = inboxZeroRoute("preview", true);
  const titlesDown = new Error("titles down");
  const rejected = assert.rejects(post(rules), titlesDown);
  await tick();
  gates.triage.resolve({ noiseIds: [] });
  gates.titles.reject(titlesDown);
  await rejected;
  assert.deepEqual(evaluations, []);
});

test("preview skips AI triage when the flag is off", async () => {
  const { post, started, gates, evaluations } = inboxZeroRoute("preview", false);
  gates.titles.resolve(doneTitles);
  assert.equal((await post(rules)).status, 200);
  assert.deepEqual(started, ["notifications", "titles"]);
  assert.deepEqual(evaluations, [{ rules: { ...rules, withoutJev: true }, titles: doneTitles }]);
});

for (const jevOn of [true, false]) {
  test(`execute waits for the ${jevOn ? "enabled" : "disabled"} flag before reading notifications`, async () => {
    const { post, started, contextReads, gates } = inboxZeroRoute("execute");
    gates.titles.resolve(doneTitles);
    const pending = post({ rules });
    await tick();
    assert.deepEqual(started, ["flag"]);
    gates.flag.resolve(jevOn);
    assert.equal((await pending).status, 409);
    assert.deepEqual(started, ["flag", "notifications", "titles"]);
    assert.deepEqual(contextReads, [jevOn]);
  });
}

test("execute refuses safe updates before any flag or notification read", async () => {
  const { post, started } = inboxZeroRoute("execute");
  assert.equal((await post({ rules: { ...rules, safeUpdates } })).status, 404);
  assert.deepEqual(started, []);
});
