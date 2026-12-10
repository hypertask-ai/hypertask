const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const stubs = {};

function stubModule(relativePath, exports) {
  stubs[`@/${relativePath.replace(/^src\//, "").replace(/\.ts$/, "")}`] = exports;
}

function loadTs(relativePath) {
  return loadModule(relativePath, stubs, { cache: new Map() });
}

function loadWithSetting(setting) {
  stubModule("src/lib/prisma.ts", {
    default: {
      userSetting: {
        findUnique: async () => setting,
      },
    },
  });
  return loadTs("src/utils/controllers/notifications/shouldNotify.ts")
    .shouldNotify;
}

const setting = (over = {}) => ({
  notification: true,
  notificationMatrix: {},
  notificationPreference: "all",
  ...over,
});

test("no settings row means no notification", async () => {
  const shouldNotify = loadWithSetting(null);
  assert.equal(await shouldNotify(1, "Mentioned", "email"), false);
});

test("master toggle kills email but leaves push alone", async () => {
  const shouldNotify = loadWithSetting(setting({ notification: false }));
  assert.equal(await shouldNotify(1, "Mentioned", "email"), false);
  assert.equal(await shouldNotify(1, "Mentioned", "push"), true);
});

test("matrix wins over the legacy preference", async () => {
  const shouldNotify = loadWithSetting(
    setting({
      notificationPreference: "nothing",
      notificationMatrix: { moves: { email: true, push: false } },
    }),
  );
  assert.equal(await shouldNotify(1, "TaskMoved", "email"), true);
  assert.equal(await shouldNotify(1, "TaskMoved", "push"), false);
});

test("categories the matrix omits fall back to the legacy preference", async () => {
  const shouldNotify = loadWithSetting(
    setting({
      notificationPreference: "nothing",
      notificationMatrix: { moves: { email: true, push: true } },
    }),
  );
  assert.equal(await shouldNotify(1, "Comment", "email"), false);
});

test("'direct' blocks task-move email, 'all' allows it", async () => {
  const direct = loadWithSetting(setting({ notificationPreference: "direct" }));
  assert.equal(await direct(1, "TaskMoved", "email"), false);

  const all = loadWithSetting(setting({ notificationPreference: "all" }));
  assert.equal(await all(1, "TaskMoved", "email"), true);
});

test("'direct' allows mentions and assignments, not follower adds or comments", async () => {
  const shouldNotify = loadWithSetting(
    setting({ notificationPreference: "direct" }),
  );
  assert.equal(await shouldNotify(1, "Mentioned", "email"), true);
  assert.equal(await shouldNotify(1, "Assigned", "email"), true);
  assert.equal(await shouldNotify(1, "AddedToFollowerInTask", "email"), false);
  assert.equal(await shouldNotify(1, "Comment", "email"), false);
});

test("'nothing' blocks everything, mentions included", async () => {
  const shouldNotify = loadWithSetting(
    setting({ notificationPreference: "nothing" }),
  );
  assert.equal(await shouldNotify(1, "Mentioned", "email"), false);
  assert.equal(await shouldNotify(1, "Mentioned", "push"), false);
});

test("a malformed matrix entry is ignored rather than thrown on", async () => {
  const shouldNotify = loadWithSetting(
    setting({
      notificationPreference: "all",
      notificationMatrix: { moves: "yes please" },
    }),
  );
  assert.equal(await shouldNotify(1, "TaskMoved", "email"), true);
});
