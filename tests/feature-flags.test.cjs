const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createJiti } = require("jiti");

const root = path.resolve(__dirname, "..");
let row = null;
let listedRows = null;
let readError = null;
let sessionUserId = 6;
let usersById = new Map();
let taskRows = [];
let changes = [];
let changeQueries = [];
let auditFails = false;
const prisma = {
  user: { findUnique: async ({ where }) => usersById.get(where.id) ?? null },
  task: { findMany: async ({ where }) => taskRows.filter(({ uniqueIndex }) => where.uniqueIndex.in.includes(uniqueIndex)) },
  featureFlagChange: {
    create: async ({ data }) => {
      if (auditFails) throw new Error("audit unavailable");
      const change = { id: changes.length + 1, createdAt: new Date(), reason: null, ...data };
      changes.push(change);
      return { ...change, user: usersById.get(data.userId) };
    },
    findMany: async (query) => {
      changeQueries.push(query);
      const byKey = new Map();
      for (const change of [...changes].sort((a, b) => b.id - a.id)) {
        if (query.where.key.in.includes(change.key) && !byKey.has(change.key)) {
          const { key, oldMode, newMode, agentName, reason, createdAt, userId } = change;
          byKey.set(key, { key, oldMode, newMode, agentName, reason, createdAt, user: usersById.get(userId) });
        }
      }
      return [...byKey.values()];
    },
  },
  featureFlag: {
    findUnique: async () => {
      if (readError) throw readError;
      return row;
    },
    findMany: async () =>
      listedRows ?? (row ? [{ key: "htpr-6921-slack-marketplace", ...row }] : []),
    upsert: async ({ where, create, update }) => {
      const data = row ? update : create;
      row = { ...(row ?? {}), ...data, key: where.key, updatedAt: new Date() };
      return { ...row };
    },
  },
};

prisma.$transaction = async (callback) => callback(prisma);
prisma.$executeRaw = async () => 0;

const prismaPath = path.join(root, "src/lib/prisma.ts");
require.cache[prismaPath] = {
  id: prismaPath,
  filename: prismaPath,
  loaded: true,
  exports: { __esModule: true, default: prisma },
};
const authPath = path.join(root, "src/lib/auth/getSessionUser.ts");
require.cache[authPath] = {
  id: authPath,
  filename: authPath,
  loaded: true,
  exports: { getSessionUser: async () => ({ userId: sessionUserId }) },
};
const jiti = createJiti(__filename, { interopDefault: true, alias: { "@": path.join(root, "src"), react: require.resolve("react") } });
const flags = jiti(path.join(root, "src/lib/flags.ts"));
const definitions = require("./helpers/flag-files.cjs").definitions();
const declaredDefault = (definition) => definition.defaultMode ?? (definition.kind === "bugfix" ? "EVERYONE" : "OWNER_AND_QA");

test.beforeEach(() => {
  row = null;
  listedRows = null;
  readError = null;
  sessionUserId = 6;
  taskRows = [];
  changes = [];
  changeQueries = [];
  auditFails = false;
  usersById = new Map([
    [6, { email: "valentin.yeo@gmail.com" }],
    [985, { email: "valentin@hypertask.ai" }],
  ]);
});

test("flags page dropdown filters are permanent and no longer registered", async () => {
  const key = "htpr-7069-flags-dropdown-filters";
  assert.equal(flags.HTPR_7069_FLAGS_DROPDOWN_FILTERS_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("Ctrl+J split tasks are permanent and their flag is gone", async () => {
  assert.equal(flags.HTPR_7056_CTRLJ_SPLIT_TASKS_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === "htpr-7056-ctrlj-split-tasks"), false);
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === "htpr-7056-ctrlj-split-tasks"), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, "htpr-7056-ctrlj-split-tasks"), false);
});

test("Background Claude 5.5 fix defaults to Everyone as a bugfix and respects OFF", async () => {
  const key = flags.HTPR_7075_BACKGROUND_CLAUDE_FLAG;
  assert.equal(key, "htpr-7075-background-claude");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(entry.shippedOn, "2026-10-10");
  assert.equal(entry.ticketUrl, "https://app.hypertask.ai/detail/project-15/7075");
  assert.deepEqual(await Promise.all([0, 985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true, true]);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 0), false);
});

test("task-writer empty draft and research fix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7060_TASK_WRITER_EMPTY_AND_RESEARCH_FLAG;
  assert.equal(key, "htpr-7060-task-writer-empty-and-research");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(entry.shippedOn, "2026-10-10");
  assert.equal(entry.ticketUrl, "https://app.hypertask.ai/detail/project-15/7060");
  assert.deepEqual(await Promise.all([985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true]);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 985), false);
});

test("agent reaction webhook fix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7095_REACTION_WEBHOOK_FLAG;
  assert.equal(key, "htpr-7095-reaction-webhook");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(entry.shippedOn, "2026-10-10");
  assert.equal(entry.ticketUrl, "https://app.hypertask.ai/detail/project-15/7095");
  assert.deepEqual(await Promise.all([985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true]);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 985), false);
});

test("deleted saved view leaves the tabs fix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7097_DELETED_VIEW_LEAVES_TABS_FLAG;
  assert.equal(key, "htpr-7097-deleted-view-leaves-tabs");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(entry.shippedOn, "2026-10-11");
  assert.equal(entry.ticketUrl, "https://app.hypertask.ai/detail/project-15/7097");
  assert.deepEqual(await Promise.all([985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true]);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 985), false);
});

test("task-writer real error fix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7077_TASK_WRITER_REAL_ERROR_FLAG;
  assert.equal(key, "htpr-7077-task-writer-real-error");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(entry.shippedOn, "2026-10-10");
  assert.equal(entry.ticketUrl, "https://app.hypertask.ai/detail/project-15/7077");
  assert.deepEqual(await Promise.all([985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true]);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 985), false);
});

test("Full task tag names default to Everyone as a bugfix and respect OFF", async () => {
  const key = flags.HTPR_7020_TAG_FULL_NAME_FLAG;
  assert.equal(key, "htpr-7020-tag-full-name");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.deepEqual(await Promise.all([6, 985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true, true]);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("Ctrl+J deadline extraction defaults Everyone as a bugfix and respects OFF", async () => {
  const key = flags.HTPR_7054_CTRLJ_DUE_DATE_FLAG;
  assert.equal(key, "htpr-7054-ctrlj-due-date");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
  assert.equal(require("../e2e/smoke/production-flag-modes.json").modes[key], "EVERYONE");
});

test("Inbox reminder returns default to Everyone as a bugfix and respect OFF", async () => {
  const key = flags.HTPR_7064_INBOX_REMIND_RETURNS_FLAG;
  assert.equal(key, "htpr-7064-inbox-remind-returns");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.deepEqual(await Promise.all([6, 985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true, true]);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("Ctrl+O ticket sources default to Everyone as a bugfix and respect OFF", async () => {
  const key = flags.HTPR_7050_CTRL_O_LINKS_FLAG;
  assert.equal(key, "htpr-7050-ctrl-o-links");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(snapshot.modes[key], "EVERYONE");
});

test("ticket reminders without Inbox items default to Everyone as a bugfix and respect OFF", async () => {
  const key = flags.HTPR_7061_REMIND_WITHOUT_INBOX_FLAG;
  assert.equal(key, "htpr-7061-remind-without-inbox");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.deepEqual(await Promise.all([6, 985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true, true]);
  row = { mode: "OFF" };
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("image chat task refresh is an Everyone bugfix and respects OFF", async () => {
  const { HTPR_7049_RELOAD_AFTER_IMAGE_CHAT_FLAG: key } = flags;
  assert.equal(key, "htpr-7049-reload-after-image-chat");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
});

test("phone shortcuts help is an Everyone-default bugfix and respects OFF", async () => {
  const key = flags.HTPR_7045_SHORTCUTS_HELP_PHONE_FLAG;
  assert.equal(key, "htpr-7045-shortcuts-help-phone");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(entry.ticketUrl, "https://app.hypertask.ai/detail/project-15/7045");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.deepEqual(await Promise.all([6, 985, 2343, 7].map((id) => flags.isFeatureEnabled(key, id))), [true, true, true, true]);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.deepEqual(await Promise.all([6, 985, 2343, 7].map((id) => flags.isFeatureEnabled(key, id))), [false, false, false, false]);
});

test("sign-in expiry copy is an Everyone bugfix including anonymous recipients and respects OFF", async () => {
  const { HTPR_7032_EMAIL_EXPIRY_COPY_FLAG: key } = flags;
  assert.equal(key, "htpr-7032-email-expiry-copy");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 0), true);
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 0), false);
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
});

test("Haiku 5.5 is permanent and its flag is gone", async () => {
  assert.equal(flags.HTPR_7010_HAIKU_5_5_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === "htpr-7010-haiku-5-5"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-7010-haiku-5-5"), false);
});

test("invite email bugfix defaults to Everyone and respects OFF", async () => {
  const { HTPR_7031_INVITE_EMAIL_FLAG: key } = flags;
  assert.equal(key, "htpr-7031-invite-email");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 2343), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
  assert.equal(await flags.isFeatureEnabled(key, 2343), false);
});

test("phone New Task title behavior is permanent and its flag is gone", async () => {
  assert.equal(flags.HTPR_6970_PHONE_NEW_TASK_TITLE_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === "htpr-6970-phone-new-task-title"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-6970-phone-new-task-title"), false);
});

test("quick-add view context is permanent and absent from the registry", () => {
  assert.equal(flags.FEATURE_FLAG_KEYS.includes("htpr-6993-quick-add-view-context"), false);
});

test("new-task window view context is no longer registered", async () => {
  assert.equal(flags.HTPR_6997_NEW_TASK_WINDOW_VIEW_CONTEXT_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === "htpr-6997-new-task-window-view-context"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-6997-new-task-window-view-context"), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, "htpr-6997-new-task-window-view-context"), false);
});

test("Ctrl+J view context is permanent and its flag is gone", async () => {
  assert.equal(flags.HTPR_6999_CTRL_J_VIEW_CONTEXT_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === "htpr-6999-ctrl-j-view-context"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-6999-ctrl-j-view-context"), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, "htpr-6999-ctrl-j-view-context"), false);
});

test("Commenter search is permanent and no longer registered", async () => {
  assert.equal(flags.HTPR_6880_SEARCH_COMMENTER_FLAG, undefined);
  assert.equal(definitions.some(definition => definition.key === "htpr-6880-search-commenter"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-6880-search-commenter"), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, "htpr-6880-search-commenter"), false);
});

test("Inbox E first press is permanent and no longer registered", async () => {
  assert.equal(flags.HTPR_7002_INBOX_E_FIRST_PRESS_FLAG, undefined);
  assert.equal(definitions.some(definition => definition.key === "htpr-7002-inbox-e-first-press"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-7002-inbox-e-first-press"), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, "htpr-7002-inbox-e-first-press"), false);
});

test("phone board cold-start is permanent and no longer registered", async () => {
  assert.equal(Object.hasOwn(flags, "HTPR_7016_PHONE_BOARD_COLD_START_FLAG"), false);
  assert.equal(definitions.some(entry => entry.key === "htpr-7016-phone-board-cold-start"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-7016-phone-board-cold-start"), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, "htpr-7016-phone-board-cold-start"), false);
});

test("web-writing task writer style is permanent and no longer registered", async () => {
  const key = ["htpr", "7342", "web", "writing", "task", "writer"].join("-");
  const identifier = ["HTPR", "7342", "WEB", "WRITING", "TASK", "WRITER", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("compose board chip is permanent and no longer registered", async () => {
  const key = ["htpr", "7053", "compose", "board", "chip"].join("-");
  const identifier = ["HTPR", "7053", "COMPOSE", "BOARD", "CHIP", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("edit-with-ai ticket actions are permanent and no longer registered", async () => {
  const key = ["htpr", "7337", "edit", "with", "ai"].join("-");
  const identifier = ["HTPR", "7337", "EDIT", "WITH", "AI", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("phone task writer sheet is permanent and no longer registered", async () => {
  const key = ["htpr", "6891", "phone", "task", "writer", "sheet"].join("-");
  const identifier = ["HTPR", "6891", "PHONE", "TASK", "WRITER", "SHEET", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("task-writing progress is permanent and no longer registered", async () => {
  const key = ["htpr", "6951", "task", "writing", "progress"].join("-");
  const identifier = ["HTPR", "6951", "TASK", "WRITING", "PROGRESS", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("new task window is permanent and no longer registered", async () => {
  const key = ["htpr", "6937", "new", "task", "window"].join("-");
  const identifier = ["HTPR", "6937", "NEW", "TASK", "WINDOW", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("the compose task writer is permanent and no longer registered", async () => {
  const key = ["htpr", "6929", "compose", "task", "writer"].join("-");
  const identifier = ["HTPR", "6929", "COMPOSE", "TASK", "WRITER", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("agent reactions guidance is permanent and no longer registered", async () => {
  const key = ["htpr", "7122", "agent", "reactions"].join("-");
  const identifier = ["HTPR", "7122", "AGENT", "REACTIONS", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("AI feedback is permanent and no longer registered", async () => {
  const key = ["htpr", "7195", "ai", "feedback"].join("-");
  const identifier = ["HTPR", "7195", "AI", "FEEDBACK", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("demo login own-board bugfix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7035_DEMO_LOGIN_OWN_BOARD_FLAG;
  assert.equal(key, "htpr-7035-demo-login-own-board");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("Ctrl+K column-delete bugfix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7036_CTRLK_COLUMN_DELETE_KEEPS_CARDS_FLAG;
  assert.equal(key, "htpr-7036-ctrlk-column-delete-keeps-cards");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("double-click editing bugfix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7044_DOUBLE_CLICK_TO_EDIT_FLAG;
  assert.equal(key, "htpr-7044-double-click-to-edit");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("last-column delete message bugfix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7040_LAST_COLUMN_DELETE_MESSAGE_FLAG;
  assert.equal(key, "htpr-7040-last-column-delete-message");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("last-column no-empty-board-flash bugfix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7043_NO_EMPTY_BOARD_FLASH_FLAG;
  assert.equal(key, "htpr-7043-no-empty-board-flash");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("email signup demo-board bugfix defaults to Everyone and respects OFF", async () => {
  const key = flags.HTPR_7029_KEEP_DEMO_BOARD_ON_EMAIL_SIGNUP_FLAG;
  assert.equal(key, "htpr-7029-keep-demo-board-on-email-signup");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 6), false);
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});

test("admin access requires the signed, active owner", async () => {
  assert.equal(await flags.isFeatureFlagOwner(new Headers()), true);
  sessionUserId = 7;
  assert.equal(await flags.isFeatureFlagOwner(new Headers()), false);
  sessionUserId = 6;
  usersById.clear();
  assert.equal(await flags.isFeatureFlagOwner(new Headers()), false);
});

test("owner access requires both the approved id and login identity", async () => {
  usersById.set(6, { email: "someone@example.com" });
  assert.equal(await flags.isFeatureFlagOwner(new Headers()), false);
  usersById.set(6, { email: "VALENTIN.YEO@GMAIL.COM" });
  assert.equal(await flags.isFeatureFlagOwner(new Headers()), true);
  sessionUserId = 42;
  usersById.set(42, { email: "valentin.yeo@gmail.com" });
  assert.equal(await flags.isFeatureFlagOwner(new Headers()), false);
});

test("QA access requires both the approved id and login identity", async () => {
  assert.equal(await flags.isFeatureEnabled("htpr-6936-ask-ai-fullscreen", 985), true);
  usersById.set(985, { email: "someone@example.com" });
  assert.equal(await flags.isFeatureEnabled("htpr-6936-ask-ai-fullscreen", 985), false);
  usersById.set(7, { email: "valentin@hypertask.ai" });
  assert.equal(await flags.isFeatureEnabled("htpr-6936-ask-ai-fullscreen", 7), false);
});

test("feature flag modes enforce owner, QA, everyone, and off access", () => {
  assert.equal(flags.featureFlagModeEnabled("OWNER_ONLY", true, false), true);
  assert.equal(flags.featureFlagModeEnabled("OWNER_ONLY", false, true), false);
  assert.equal(flags.featureFlagModeEnabled("OWNER_AND_QA", true, false), true);
  assert.equal(flags.featureFlagModeEnabled("OWNER_AND_QA", false, true), true);
  assert.equal(flags.featureFlagModeEnabled("OWNER_AND_QA", false, false), false);
  assert.equal(flags.featureFlagModeEnabled("EVERYONE", false, false), true);
  assert.equal(flags.featureFlagModeEnabled("OFF", true, true), false);
});

test("declared flags default to Owner + QA, except Everyone-default bugfix flags", async () => {
  assert.ok(flags.FEATURE_FLAG_KEYS.length > 0);
  for (const definition of definitions) {
    const mode = declaredDefault(definition);
    assert.deepEqual(
      await Promise.all([6, 985, 7].map((userId) => flags.isFeatureEnabled(definition.key, userId))),
      [6, 985, 7].map((id) => flags.featureFlagModeEnabled(mode, id === 6, id === 985)),
      `${definition.key} should use its declared rollout default`,
    );
  }
});

test("permanent MCP wrapper is absent from the flag registry", async () => {
  assert.equal("HTPR_6926_MCP_ROUTE_WRAPPER_FLAG" in flags, false);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes("htpr-6926-mcp-route-wrapper"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(row => row.key === "htpr-6926-mcp-route-wrapper"), false);
});

test("permanent assignee preservation is absent from the flag registry", async () => {
  assert.equal("HTPR_6962_KEEP_ASSIGNEE_FLAG" in flags, false);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes("htpr-6962-keep-assignee"), false);
  assert.equal(definitions.some(entry => entry.key === "htpr-6962-keep-assignee"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-6962-keep-assignee"), false);
});

test("permanent back-first-open behavior is absent from the flag registry", async () => {
  assert.equal("HTPR_6991_BACK_FIRST_OPEN_FLAG" in flags, false);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes("htpr-6991-back-first-open"), false);
  assert.equal(definitions.some(entry => entry.key === "htpr-6991-back-first-open"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-6991-back-first-open"), false);
});

test("board-back is no longer registered", async () => {
  assert.equal(Object.hasOwn(flags, "HTPR_7003_BOARD_BACK_FLAG"), false);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes("htpr-7003-board-back"), false);
  assert.equal(definitions.some(entry => entry.key === "htpr-7003-board-back"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-7003-board-back"), false);
});

test("permanent cached refresh behavior is no longer registered as a flag", async () => {
  assert.equal(flags.HTPR_7004_NO_LOADING_FLASH_FLAG, undefined);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-7004-no-loading-flash"), false);
});

test("phone-first-load JavaScript behavior no longer has a registry flag", async () => {
  assert.equal(flags.HTPR_7008_PHONE_FIRST_LOAD_JS_FLAG, undefined);
  assert.ok(!definitions.some(entry => entry.key === "htpr-7008-phone-first-load-js"));
  assert.ok(!(await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-7008-phone-first-load-js"));
});

test("phone first paint no longer has a feature flag", async () => {
  assert.equal(flags.HTPR_7008_PHONE_FIRST_PAINT_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === "htpr-7008-phone-first-paint"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-7008-phone-first-paint"), false);
});

test("subtask-link is absent from the registry after becoming permanent", async () => {
  assert.equal(flags.HTPR_6972_SUBTASK_LINK_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === "htpr-6972-subtask-link"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-6972-subtask-link"), false);
});

test("the retired My Tasks table columns flag is hidden, immutable and enabled for old tabs", async () => {
  const key = "htpr-6456-my-tasks-table-columns";
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261106123700_drop_htpr_6456_my_tasks_table_columns_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  for (const mode of flags.FEATURE_FLAG_MODES) {
    listedRows = [
      { key, mode, updatedAt: new Date() },
      { key: "htpr-7069-flags-dropdown-filters", mode: "OWNER_AND_QA", updatedAt: null },
    ];
    row = { mode, updatedAt: new Date() };
    const listedKeys = new Set((await flags.listFeatureFlagModes()).map((flag) => flag.key));
    assert.ok(listedKeys.has("htpr-7069-flags-dropdown-filters"), "positive control remains listed");
    assert.equal(listedKeys.has(key), false);
    for (const userId of [6, 985, 2343]) {
      assert.equal((await flags.featureFlagsForUser(userId))[key], true);
    }
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
  row = null;
  assert.equal((await flags.featureFlagsForUser(2343))[key], true);
});

test("inbox next-open no longer has a feature flag", async () => {
  assert.equal(flags.HTPR_7000_INBOX_NEXT_OPEN_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === "htpr-7000-inbox-next-open"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-7000-inbox-next-open"), false);
});

test("size label clicks no longer have a feature flag", async () => {
  assert.equal(flags.HTPR_6978_SIZE_LABEL_CLICK_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === "htpr-6978-size-label-click"), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === "htpr-6978-size-label-click"), false);
});

test("my tasks filter parity flag is retired after becoming permanent", async () => {
  const key = "htpr-6447-my-tasks-filter-parity";
  assert.equal(flags.MY_TASKS_FILTER_PARITY_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261106120000_drop_htpr_6447_my_tasks_filter_parity_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  assert.equal((await flags.featureFlagsForUser(985))[key], undefined);
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  listedRows = [];
});

test("prompt cache flag is retired after becoming permanent", async () => {
  const key = "htpr-7076-prompt-cache";
  assert.equal(flags.HTPR_7076_PROMPT_CACHE_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261106120000_drop_htpr_7076_prompt_cache_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  assert.equal((await flags.featureFlagsForUser(985))[key], undefined);
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  listedRows = [];
});

test("column analytics flag is retired and column events stay server-side", async () => {
  const key = "htpr-7273-column-events";
  assert.equal(flags.HTPR_7273_COLUMN_EVENTS_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261106120000_drop_htpr_7273_column_events_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  assert.equal((await flags.featureFlagsForUser(985))[key], undefined);
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  listedRows = [];
});

test("server first-screen flag is retired and scoped flag seeds reuse server evaluation", async () => {
  const key = "htpr-6934-server-first-screen";
  assert.equal(flags.HTPR_6934_SERVER_FIRST_SCREEN_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261105120000_drop_htpr_6934_server_first_screen_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  assert.equal((await flags.featureFlagsForUser(985))[key], undefined);
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  listedRows = [];
  const { getFirstScreenFlagSeed } = jiti(path.join(root, "src/lib/firstScreen/serverFlags.ts"));
  const clock = "2026-10-04T00:30:00.000Z";
  const active = flags.HTPR_6899_STABLE_LAYOUT_FLAG;
  assert.deepEqual(await getFirstScreenFlagSeed(985, [active, "missing"], clock), {
    accountId: 985, evaluatedAt: clock, values: { [active]: true, missing: false },
  });
  assert.deepEqual(await getFirstScreenFlagSeed(7, [active], clock), {
    accountId: 7, evaluatedAt: clock, values: { [active]: false },
  });
  await assert.rejects(getFirstScreenFlagSeed(0, [active], clock), /scope/);
  await assert.rejects(getFirstScreenFlagSeed(985, [active], "bad"), /scope/);
});

test("memory-only PostHog tracking flag is retired and persistence is always memory", async () => {
  const key = "htpr-7278-memory-only-tracking";
  assert.equal(flags.HTPR_7278_MEMORY_ONLY_TRACKING_FLAG, undefined);
  assert.equal(definitions.some(entry => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261106120000_drop_htpr_7278_memory_only_tracking_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  assert.equal((await flags.featureFlagsForUser(985))[key], undefined);
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  listedRows = [];
});

test("My Tasks quick-add flag is retired and default-board patches stay enabled for old tabs", async () => {
  const key = "htpr-6460-my-tasks-quick-add";
  assert.equal(flags.MY_TASKS_QUICK_ADD_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261106120000_drop_htpr_6460_my_tasks_quick_add_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  for (const userId of [6, 985, 42]) {
    assert.equal(await flags.isFeatureEnabled(key, userId), false);
    assert.equal((await flags.featureFlagsForUser(userId))[key], true);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
});

test("the retired My Tasks snooze flag is hidden, immutable and enabled for old tabs", async () => {
  const key = "htpr-6461-my-tasks-snooze";
  assert.equal(flags.MY_TASKS_SNOOZE_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261106120000_drop_htpr_6461_my_tasks_snooze_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  for (const mode of flags.FEATURE_FLAG_MODES) {
    listedRows = [{ key, mode, updatedAt: new Date() }];
    row = { mode, updatedAt: new Date() };
    assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
    for (const userId of [6, 985, 42]) {
      assert.equal((await flags.featureFlagsForUser(userId))[key], true);
    }
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
  row = null;
  assert.equal((await flags.featureFlagsForUser(42))[key], true);
});

test("stable layout has its own dated Owner + QA flag and respects OFF", async () => {
  assert.equal(flags.HTPR_6899_STABLE_LAYOUT_FLAG, "htpr-6899-stable-layout");
  const listed = await flags.listFeatureFlagModes();
  const stable = listed.find(({ key }) => key === flags.HTPR_6899_STABLE_LAYOUT_FLAG);
  assert.ok(stable);
  assert.equal(stable.mode, "OWNER_AND_QA");
  assert.equal(stable.shippedOn, "2026-10-03");
  assert.equal(stable.ticketUrl, "https://app.hypertask.ai/detail/project-15/6899");
  assert.match(stable.description, /cached tickets/);
  assert.deepEqual(await Promise.all([6, 985, 7].map(userId => flags.isFeatureEnabled(stable.key, userId))), [true, true, false]);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.deepEqual(await Promise.all([6, 985, 7].map(userId => flags.isFeatureEnabled(stable.key, userId))), [false, false, false]);
});

test("search Ask AI fullscreen has its own Owner + QA flag and respects OFF", async () => {
  const key = flags.HTPR_6936_ASK_AI_FULLSCREEN_FLAG;
  assert.equal(key, "htpr-6936-ask-ai-fullscreen");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.ok(entry);
  assert.equal(entry.mode, "OWNER_AND_QA");
  assert.equal(entry.ticketUrl, "https://app.hypertask.ai/detail/project-15/6936");
  assert.deepEqual(await Promise.all([6, 985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true, false]);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.deepEqual(await Promise.all([6, 985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [false, false, false]);
});

test("per-user flag responses distinguish QA from normal members", async () => {
  const qaFlags = await flags.featureFlagsForUser(985);
  const normalFlags = await flags.featureFlagsForUser(7);
  assert.equal(qaFlags["htpr-6936-ask-ai-fullscreen"], true);
  assert.equal(normalFlags["htpr-6936-ask-ai-fullscreen"], false);
});

test("stored owner-only flags stay unavailable to QA until changed", async () => {
  row = { mode: "OWNER_ONLY", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled("htpr-6921-slack-marketplace", 6), true);
  assert.equal(await flags.isFeatureEnabled("htpr-6921-slack-marketplace", 985), false);
  await flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "OWNER_AND_QA");
  assert.equal(await flags.isFeatureEnabled("htpr-6921-slack-marketplace", 985), true);
});

test("database failures fail closed instead of becoming the default", async () => {
  readError = new Error("database unavailable");
  await assert.rejects(flags.isFeatureEnabled("htpr-6921-slack-marketplace", 6), /database unavailable/);
});

test("declared flags remain listed with ticket details and can be changed", async () => {
  const listed = await flags.listFeatureFlagModes();
  assert.deepEqual(
    listed.map(({ key, mode, updatedAt }) => ({ key, mode, updatedAt })),
    definitions.map((definition) => ({ key: definition.key, mode: declaredDefault(definition), updatedAt: null })),
  );
  listed.forEach(({ key, description, ticketUrl, shippedOn }) => {
    assert.ok(description.length > 20, `${key} needs a useful description`);
    assert.match(shippedOn, /^\d{4}-\d{2}-\d{2}$/, `${key} needs a shippedOn day`);
    const ticketNumber = key.match(/^htpr-(\d+)-/)?.[1];
    assert.equal(
      ticketUrl,
      ticketNumber ? `https://app.hypertask.ai/detail/project-15/${ticketNumber}` : null,
    );
  });

  const changed = await flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "EVERYONE");
  assert.equal(changed.mode, "EVERYONE");
  assert.match(changed.description, /Slack support page/);
  assert.equal(changed.ticketUrl, "https://app.hypertask.ai/detail/project-15/6921");
  assert.equal(await flags.isFeatureEnabled("htpr-6921-slack-marketplace", 7), true);
});

test("switching to Everyone starts a fresh removal countdown", async () => {
  const before = Date.now();
  const released = await flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "EVERYONE");
  assert.ok(released.releasedAt.getTime() >= before);

  row.releasedAt = new Date("2026-01-01T00:00:00.000Z");
  row.removalTaskId = 4242;
  const again = await flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "EVERYONE");
  assert.equal(again.releasedAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(again.removalTaskId, 4242);

  await flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "OWNER_ONLY");
  const rereleased = await flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "EVERYONE");
  assert.ok(rereleased.releasedAt.getTime() >= before);
  assert.equal(rereleased.removalTaskId, null);
});

test("Keep pauses removal without moving the release date", async () => {
  const released = await flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "EVERYONE");
  const kept = await flags.setFeatureFlagKeep("htpr-6921-slack-marketplace", true);
  assert.equal(kept.keep, true);
  assert.equal(kept.mode, "EVERYONE");
  assert.equal(kept.releasedAt.toISOString(), released.releasedAt.toISOString());

  const resumed = await flags.setFeatureFlagKeep("htpr-6921-slack-marketplace", false);
  assert.equal(resumed.keep, false);
  assert.equal(resumed.releasedAt.toISOString(), released.releasedAt.toISOString());

  await assert.rejects(flags.setFeatureFlagKeep("not a valid key!", true), /Invalid feature flag/);
});

test("legacy database flags stay visible, safe, and updateable", async () => {
  const updatedAt = new Date("2026-09-04T12:00:00.000Z");
  listedRows = [
    { key: "htpr-1111-aaa", mode: "OFF", updatedAt },
    { key: "legacy-rollout", mode: "OWNER_ONLY", updatedAt },
  ];

  const listed = await flags.listFeatureFlagModes();
  const ticketNamed = listed.find(({ key }) => key === "htpr-1111-aaa");
  assert.equal(ticketNamed.description, "This older feature flag has no description in this version of the app.");
  assert.equal(ticketNamed.ticketUrl, "https://app.hypertask.ai/detail/project-15/1111");
  const malformed = listed.find(({ key }) => key === "legacy-rollout");
  assert.equal(malformed.ticketUrl, null);

  row = { mode: "OFF", updatedAt };
  const changed = await flags.setFeatureFlagMode("htpr-1111-aaa", "OWNER_ONLY");
  assert.equal(changed.mode, "OWNER_ONLY");
  assert.equal(changed.ticketUrl, "https://app.hypertask.ai/detail/project-15/1111");
});

test("the retired factory flag remains off for old deployments but disappears from this app", async () => {
  listedRows = [
    {
      key: "hyfa-43-factory-owner-preview",
      mode: "OFF",
      updatedAt: new Date("2026-09-11T09:10:03.975Z"),
    },
  ];
  row = { mode: "EVERYONE", updatedAt: new Date() };

  assert.equal(await flags.isFeatureEnabled("hyfa-43-factory-owner-preview", 6), false);
  assert.equal(
    (await flags.listFeatureFlagModes()).some(
      ({ key }) => key === "hyfa-43-factory-owner-preview",
    ),
    false,
  );
  await assert.rejects(
    flags.setFeatureFlagMode("hyfa-43-factory-owner-preview", "EVERYONE"),
    /Unknown feature flag/,
  );
});

test("the retired infra board-check flag is hidden and not editable", async () => {
  const key = "yper4-123-board-check";
  listedRows = [{ key, mode: "OWNER_AND_QA", updatedAt: new Date() }];
  row = { mode: "OWNER_AND_QA", updatedAt: new Date() };

  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === key), false);
  await assert.rejects(flags.setFeatureFlagMode(key, "OFF"), /Unknown feature flag/);
});

test("the retired core-actions smoke flag is hidden and not editable", async () => {
  const key = "htpr-6236-core-actions-smoke";
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  row = { mode: "EVERYONE", updatedAt: new Date() };

  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === key), false);
  await assert.rejects(flags.setFeatureFlagMode(key, "OFF"), /Unknown feature flag/);
});

test("the retired infra flag-pages key is hidden and cannot be re-enabled", async () => {
  const key = "yper4-160-flag-pages";
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  row = { mode: "EVERYONE", updatedAt: new Date() };

  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === key), false);
  for (const userId of [6, 985, 42]) {
    assert.equal(await flags.isFeatureEnabled(key, userId), false);
    assert.equal((await flags.featureFlagsForUser(userId))[key], undefined);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
});

for (const key of ["htpr-6072-shallow-board-switch", "htpr-6254-heic-heif-attachments", "htpr-6035-agent-chat-skills", "htpr-6938-my-tasks-icon-controls"]) test(`the retired ${key} stays on in client payloads but is not editable`, async () => {
  listedRows = [{ key, mode: "OFF", updatedAt: new Date() }];
  row = { mode: "OFF", updatedAt: new Date() };

  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === key), false);
  for (const userId of [6, 985, 42]) {
    assert.equal((await flags.featureFlagsForUser(userId))[key], true);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "OFF"), /Unknown feature flag/);
  listedRows = [];
  assert.equal((await flags.featureFlagsForUser(42))[key], true);
});

test("the retired mobile Agent Chat viewport flag is hidden, immutable and enabled for old tabs", async () => {
  const key = "htpr-6129-mobile-agent-chat-viewport";
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  for (const mode of flags.FEATURE_FLAG_MODES) {
    listedRows = [
      { key, mode, updatedAt: new Date() },
      { key: "htpr-7058-flags-page-url-filters", mode: "OWNER_AND_QA", updatedAt: null },
    ];
    row = { mode, updatedAt: new Date() };
    const listedKeys = new Set((await flags.listFeatureFlagModes()).map((flag) => flag.key));
    assert.ok(listedKeys.has("htpr-7058-flags-page-url-filters"), "positive control remains listed");
    assert.equal(listedKeys.has(key), false);
    for (const userId of [6, 985, 2343]) {
      assert.equal((await flags.featureFlagsForUser(userId))[key], true);
    }
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
  row = null;
  assert.equal((await flags.featureFlagsForUser(2343))[key], true);
});

test("the retired lazy emoji list flag is hidden, immutable and enabled for old tabs", async () => {
  const key = "htpr-6059-lazy-emoji-list";
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  for (const mode of flags.FEATURE_FLAG_MODES) {
    listedRows = [
      { key, mode, updatedAt: new Date() },
      { key: "htpr-7058-flags-page-url-filters", mode: "OWNER_AND_QA", updatedAt: null },
    ];
    row = { mode, updatedAt: new Date() };
    const listedKeys = new Set((await flags.listFeatureFlagModes()).map((flag) => flag.key));
    assert.ok(listedKeys.has("htpr-7058-flags-page-url-filters"), "positive control remains listed");
    assert.equal(listedKeys.has(key), false);
    for (const userId of [6, 985, 2343]) {
      assert.equal((await flags.featureFlagsForUser(userId))[key], true);
    }
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
  row = null;
  assert.equal((await flags.featureFlagsForUser(2343))[key], true);
});

test("the retired comment shortcuts flag is hidden, immutable and enabled for old tabs", async () => {
  const key = "htpr-5913-consistent-comment-shortcuts";
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  for (const mode of flags.FEATURE_FLAG_MODES) {
    listedRows = [
      { key, mode, updatedAt: new Date() },
      { key: "htpr-7058-flags-page-url-filters", mode: "OWNER_AND_QA", updatedAt: null },
    ];
    row = { mode, updatedAt: new Date() };
    const listedKeys = new Set((await flags.listFeatureFlagModes()).map((flag) => flag.key));
    assert.ok(listedKeys.has("htpr-7058-flags-page-url-filters"), "positive control remains listed");
    assert.equal(listedKeys.has(key), false);
    for (const userId of [6, 985, 2343]) {
      assert.equal((await flags.featureFlagsForUser(userId))[key], true);
    }
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
  row = null;
  assert.equal((await flags.featureFlagsForUser(2343))[key], true);
});

test("ticket titles are only fetched when requested, and cover undeclared stored keys too", async () => {
  listedRows = [{ key: "htpr-1111-aaa", mode: "OFF", updatedAt: null }];
  taskRows = [
    { uniqueIndex: 6921, title: "Slack Marketplace" },
    { uniqueIndex: 1111, title: "Some legacy ticket" },
  ];

  const withoutTitles = await flags.listFeatureFlagModes();
  withoutTitles.forEach(({ ticketTitle }) => assert.equal(ticketTitle, null));

  const withTitles = await flags.listFeatureFlagModes({ includeTicketTitles: true });
  const declared = withTitles.find(({ key }) => key === "htpr-6921-slack-marketplace");
  assert.equal(declared.ticketTitle, "Slack Marketplace");
  const undeclaredStored = withTitles.find(({ key }) => key === "htpr-1111-aaa");
  assert.equal(undeclaredStored.ticketTitle, "Some legacy ticket");
});

test("unknown flags fail closed and cannot create rows", async () => {
  assert.equal(await flags.isFeatureEnabled("unknown-flag", 6), false);
  await assert.rejects(flags.setFeatureFlagMode("unknown-flag", "OFF"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagMode("Bad Flag", "OFF"), /Invalid feature flag/);
});

const retiredInfraKeys = [
  "htpr-6091-feature-flags",
  "htpr-6133-feature-flag-details",
  "htpr-6176-flag-ticket-title",
  "htpr-6179-flag-sort-filter",
  "htpr-6191-flag-ship-date-clusters",
  "htpr-6193-flag-removal-countdown",
  "htpr-6800-flag-ticket-id",
  "htpr-6653-admin-team-comp",
  "htpr-6118-comment-reactions-api",
  "htpr-6123-add-typescript-agent-sdk",
  "htpr-6124-agent-dev-loop",
  "htpr-6348-agent-access-delegation",
  "htpr-6473-get-agent",
  "htpr-6530-mcp-list-query",
  "htpr-6531-deferred-mcp-tools",
  "htpr-6532-stateless-mcp",
  "htpr-6268-agent-visibility",
  "htpr-6320-ai-observability",
  "htpr-6673-capture-user-signed-up-in-posthog"
];

test("the 19 retired infra flags are hidden, immutable and enabled for old tabs", async () => {
  listedRows = retiredInfraKeys.map((key) => ({ key, mode: "OFF", updatedAt: new Date() }));
  listedRows.push({ key: "htpr-7058-flags-page-url-filters", mode: "OWNER_AND_QA", updatedAt: null });
  const listed = await flags.listFeatureFlagModes();
  const listedKeys = new Set(listed.map(({ key }) => key));
  assert.ok(listedKeys.has("htpr-7058-flags-page-url-filters"), "positive control remains listed");
  for (const key of retiredInfraKeys) {
    assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false, key);
    assert.equal(listedKeys.has(key), false, key);
    await assert.rejects(flags.setFeatureFlagMode(key, "OFF"), /Unknown feature flag/);
    await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  }
  for (const userId of [6, 985, 42]) {
    const clientFlags = await flags.featureFlagsForUser(userId);
    for (const key of retiredInfraKeys) assert.equal(clientFlags[key], true, key);
  }
});

test("the retired My Tasks overdue badges flag is hidden, immutable and enabled for old tabs", async () => {
  const key = "htpr-6459-my-tasks-overdue-badges";
  assert.equal(flags.MY_TASKS_OVERDUE_BADGES_FLAG, undefined);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  for (const mode of flags.FEATURE_FLAG_MODES) {
    listedRows = [
      { key, mode, updatedAt: new Date() },
      { key: "htpr-7069-flags-dropdown-filters", mode: "OWNER_AND_QA", updatedAt: null },
    ];
    row = { mode, updatedAt: new Date() };
    const listedKeys = new Set((await flags.listFeatureFlagModes()).map((flag) => flag.key));
    assert.ok(listedKeys.has("htpr-7069-flags-dropdown-filters"), "positive control remains listed");
    assert.equal(listedKeys.has(key), false);
    for (const userId of [6, 985, 2343]) {
      assert.equal((await flags.featureFlagsForUser(userId))[key], true);
    }
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261107120000_drop_htpr_6459_my_tasks_overdue_badges_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
});

test("the retired My Tasks scopes flag is hidden, immutable and enabled for old tabs", async () => {
  const key = "htpr-6457-my-tasks-scopes";
  listedRows = [{ key, mode: "OFF", updatedAt: new Date() }];
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === key), false);
  for (const userId of [985, 42]) {
    assert.equal((await flags.featureFlagsForUser(userId))[key], true);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
});

test("the retired scoped refetch flag is hidden, immutable and enabled for old tabs", async () => {
  const key = "htpr-6166-scoped-board-refetch";
  listedRows = [
    { key, mode: "OFF", updatedAt: new Date() },
    { key: "htpr-7058-flags-page-url-filters", mode: "OWNER_AND_QA", updatedAt: null },
  ];
  const listedKeys = new Set((await flags.listFeatureFlagModes()).map(({ key }) => key));
  assert.ok(listedKeys.has("htpr-7058-flags-page-url-filters"), "positive control remains listed");
  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal(listedKeys.has(key), false);
  for (const userId of [985, 42]) {
    assert.equal((await flags.featureFlagsForUser(userId))[key], true);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
});

test("the removed inbox archive flag is hidden, disabled and cannot be restored", async () => {
  const key = "htpr-6160-inbox-archive-cluster";
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  row = { mode: "EVERYONE", updatedAt: new Date() };

  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === key), false);
  for (const userId of [6, 985, 42]) {
    assert.equal(await flags.isFeatureEnabled(key, userId), false);
    assert.equal((await flags.featureFlagsForUser(userId))[key], undefined);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
});

test("the removed new-task draft flag is hidden, disabled and cannot be restored", async () => {
  const key = "htpr-6157-new-task-auto-description";
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  row = { mode: "EVERYONE", updatedAt: new Date() };

  assert.equal(flags.FEATURE_FLAG_KEYS.includes(key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === key), false);
  for (const userId of [6, 985, 42]) {
    assert.equal(await flags.isFeatureEnabled(key, userId), false);
    assert.equal((await flags.featureFlagsForUser(userId))[key], undefined);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
});

test("bugfix defaults enable everyone, respect stored Off and list the same runtime mode", async (t) => {
  const fs = require("node:fs");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bugfix-flags-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixture = path.join(dir, "flags.ts");
  fs.writeFileSync(path.join(dir, "definitions.ts"), `export const FEATURE_FLAG_DEFINITIONS = ${JSON.stringify(definitions.map((definition) => definition.key === "htpr-6177-auto-task-descriptions" ? { ...definition, kind: "bugfix" } : definition))};`);
  fs.writeFileSync(fixture, fs.readFileSync(path.join(root, "src/lib/flags.ts"), "utf8")
    .replaceAll("@/lib/flags/definitions", "./definitions.ts"));
  const bugfixFlags = jiti(fixture);
  const key = "htpr-6177-auto-task-descriptions";
  assert.equal(bugfixFlags.defaultFeatureFlagMode(key), "EVERYONE");
  const { localFlagModes } = await import("../scripts/premerge-local-flags.mjs");
  const defaults = Object.fromEntries(bugfixFlags.FEATURE_FLAG_KEYS.map(key => [key, bugfixFlags.defaultFeatureFlagMode(key)]));
  const seeded = localFlagModes(defaults, { "htpr-6936-ask-ai-fullscreen": false });
  assert.equal(seeded[key], "EVERYONE");
  assert.equal(seeded["htpr-6936-ask-ai-fullscreen"], "OWNER_AND_QA");
  assert.equal(await bugfixFlags.isFeatureEnabled(key, 2343), true);
  assert.equal(await bugfixFlags.featureFlagCandidateUserIds(key), null);
  assert.equal((await bugfixFlags.listFeatureFlagModes()).find(entry => entry.key === key).mode, "EVERYONE");
  assert.equal(await bugfixFlags.isFeatureEnabled("htpr-6936-ask-ai-fullscreen", 2343), false);
  row = { key, mode: "OFF" };
  assert.equal(await bugfixFlags.isFeatureEnabled(key, 2343), false);
  assert.deepEqual(await bugfixFlags.featureFlagCandidateUserIds(key), []);
  row = null;
  const released = await bugfixFlags.setFeatureFlagMode(key, "EVERYONE");
  assert.equal(released.mode, "EVERYONE");
  assert.ok(released.releasedAt instanceof Date, "persisting the release starts the normal cleanup countdown");
});

test("explicit defaults beat bugfix classification in runtime and local seeds", async (t) => {
  const fs = require("node:fs");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "explicit-bugfix-flags-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { localFlagModes } = await import("../scripts/premerge-local-flags.mjs");
  const key = "htpr-6177-auto-task-descriptions";
  for (const mode of ["OFF", "OWNER_ONLY", "OWNER_AND_QA", "EVERYONE"]) {
    const fixture = path.join(dir, `flags-${mode}.ts`);
    fs.writeFileSync(path.join(dir, `definitions-${mode}.ts`), `export const FEATURE_FLAG_DEFINITIONS = ${JSON.stringify(definitions.map((definition) => definition.key === key ? { ...definition, kind: "bugfix", defaultMode: mode } : definition))};`);
    fs.writeFileSync(fixture, fs.readFileSync(path.join(root, "src/lib/flags.ts"), "utf8")
      .replaceAll("@/lib/flags/definitions", `./definitions-${mode}.ts`));
    const fixtureFlags = jiti(fixture);
    assert.equal(fixtureFlags.defaultFeatureFlagMode(key), mode);
    assert.equal((await fixtureFlags.listFeatureFlagModes()).find(entry => entry.key === key).mode, mode);
    assert.equal(localFlagModes({ [key]: fixtureFlags.defaultFeatureFlagMode(key) }, { released: true })[key], mode);
  }
});

test("listed related keys cannot mutate registered flag metadata", async () => {
  const key = flags.HTPR_8251_DESCRIPTION_AI_EDIT_FLAG;
  const first = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  const expected = [...first.related];
  first.related.length = 0;
  const second = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.deepEqual(second.related, expected);
  assert.notEqual(second.related, first.related);
});

test("flags page type search no longer has a feature flag", async () => {
  const key = "htpr-6964-flags-page-type-search";
  assert.equal(flags.HTPR_6964_FLAGS_PAGE_TYPE_SEARCH_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261106120000_drop_htpr_6964_flags_page_type_search_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
});

test("every registered flag has a valid kind and only registered explicit related keys", async () => {
  const rows = await flags.listFeatureFlagModes();
  assert.equal(rows.length, flags.FEATURE_FLAG_KEYS.length);
  for (const entry of rows) {
    assert.ok(["bugfix", "feature", "improvement"].includes(entry.kind), entry.key);
    for (const key of entry.related ?? []) {
      assert.ok(flags.FEATURE_FLAG_KEYS.includes(key), `${entry.key} relates to ${key}`);
      assert.notEqual(entry.key, key);
    }
  }
});

test("typed property writes are no longer listed as a rollout", async () => {
  const modes = await flags.listFeatureFlagModes();
  assert.ok(modes.some((flag) => flag.key === "htpr-6921-slack-marketplace"));
  assert.equal(modes.some((flag) => flag.key === "htpr-6975-typed-writes"), false);
});

test("typed section and notification writes no longer have a feature flag", async () => {
  assert.equal(flags.HTPR_6979_TYPED_WRITES_FLAG, undefined);
  assert.equal(flags.FEATURE_FLAG_KEYS.find((key) => key === "htpr-6979-typed-writes-sections-notifications"), undefined);
  assert.equal(definitions.find((definition) => definition.key === "htpr-6979-typed-writes-sections-notifications"), undefined);
});

test("saved view deletion no longer has a feature flag", async () => {
  assert.equal(flags.HTPR_6985_DELETE_VIEW_ONCE_FLAG, undefined);
  assert.equal(flags.FEATURE_FLAG_KEYS.find((key) => key === "htpr-6985-delete-view-once"), undefined);
  assert.equal(definitions.find((definition) => definition.key === "htpr-6985-delete-view-once"), undefined);
  assert.equal((await flags.listFeatureFlagModes()).find((flag) => flag.key === "htpr-6985-delete-view-once"), undefined);
});

test("bulk inbox archive undo no longer has a feature flag", async () => {
  assert.equal(flags.HTPR_6989_BULK_ARCHIVE_UNDO_FLAG, undefined);
  assert.ok(!flags.FEATURE_FLAG_KEYS.includes("htpr-6989-bulk-archive-undo"));
  assert.ok(!(await flags.listFeatureFlagModes()).some(({ key }) => key === "htpr-6989-bulk-archive-undo"));
});

test("instant column deletion is permanent and its flag is no longer registered", async () => {
  assert.equal(flags.HTPR_6980_INSTANT_COLUMN_DELETE_FLAG, undefined);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes("htpr-6980-instant-column-delete"), false);
  assert.equal(definitions.some((flag) => flag.key === "htpr-6980-instant-column-delete"), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === "htpr-6980-instant-column-delete"), false);
});

test("board scroll restoration no longer has a feature flag", async () => {
  assert.equal(flags.HTPR_6998_BOARD_SCROLL_RESTORE_FLAG, undefined);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes("htpr-6998-board-scroll-restore"), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === "htpr-6998-board-scroll-restore"), false);
});

test("ticket page CLS fix is an Everyone-default bugfix and respects OFF", async () => {
  const key = flags.HTPR_7074_TICKET_PAGE_CLS_FLAG;
  assert.equal(key, "htpr-7074-ticket-page-cls");
  const entry = (await flags.listFeatureFlagModes()).find((flag) => flag.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.deepEqual(await Promise.all([6, 985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [true, true, true]);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.deepEqual(await Promise.all([6, 985, 7].map((userId) => flags.isFeatureEnabled(key, userId))), [false, false, false]);
});

test("narrow sidebar width is permanent and absent from the flag registry", async () => {
  assert.equal(flags.HTPR_6990_NARROW_SIDEBAR_WIDTH_FLAG, undefined);
  assert.equal(definitions.some((flag) => flag.key === "htpr-6990-narrow-sidebar-width"), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === "htpr-6990-narrow-sidebar-width"), false);
});

test("cached Inbox next navigation is permanent and its flag is no longer registered", async () => {
  assert.equal(flags.HTPR_7001_INBOX_NEXT_CACHED_FLAG, undefined);
  assert.equal(flags.FEATURE_FLAG_KEYS.includes("htpr-7001-inbox-next-cached"), false);
  assert.equal(definitions.some((flag) => flag.key === "htpr-7001-inbox-next-cached"), false);
  assert.equal((await flags.listFeatureFlagModes()).some((flag) => flag.key === "htpr-7001-inbox-next-cached"), false);
});

test("Ctrl+J chat lease fix defaults to Everyone as a bugfix and respects OFF", async () => {
  const key = flags.HTPR_7048_CTRLJ_CHAT_LEASE_FLAG;
  assert.equal(key, "htpr-7048-ctrlj-chat-lease");
  const entry = (await flags.listFeatureFlagModes()).find(entry => entry.key === key);
  assert.equal(entry.kind, "bugfix");
  assert.equal(entry.mode, "EVERYONE");
  assert.equal(flags.defaultFeatureFlagMode(key), "EVERYONE");
  assert.equal(await flags.isFeatureEnabled(key, 7), true);
  row = { mode: "OFF", updatedAt: new Date() };
  assert.equal(await flags.isFeatureEnabled(key, 7), false);
});


test("owner userId check requires both the owner id and registered email", async () => {
  assert.equal(await flags.isFeatureFlagOwnerUserId(6), true);
  assert.equal(await flags.isFeatureFlagOwnerUserId(7), false);
  usersById.set(6, { email: "other@example.test" });
  assert.equal(await flags.isFeatureFlagOwnerUserId(6), false);
});

test("actor mode changes are audited inside the locked transaction, including an unstored default", async () => {
  const key = "htpr-6921-slack-marketplace";
  const actor = { userId: 6, agentId: "runner-3", agentName: "Runner 3", reason: "https://app.hypertask.ai/detail/project-4060/215", source: "api" };
  const order = [];
  const originalLock = prisma.$executeRaw;
  const originalCreate = prisma.featureFlagChange.create;
  prisma.$executeRaw = async () => { order.push("lock"); return 0; };
  prisma.featureFlagChange.create = async (args) => { order.push("audit"); return originalCreate(args); };
  try {
    const changed = await flags.setFeatureFlagMode(key, "OWNER_AND_QA", actor);
    assert.deepEqual(order, ["lock", "audit"]);
    assert.deepEqual(changes.map(({ id, createdAt, ...data }) => data), [{ key, oldMode: null, newMode: "OWNER_AND_QA", ...actor }]);
    assert.equal(changed.lastChange.oldMode, null);
    assert.equal(changed.lastChange.actorName, "Runner 3");
    await flags.setFeatureFlagMode(key, "OWNER_AND_QA", actor);
    assert.equal(changes.length, 1);
    await flags.setFeatureFlagMode(key, "OFF", actor);
    assert.equal(changes[1].oldMode, "OWNER_AND_QA");
    assert.equal(changes[1].newMode, "OFF");
    await flags.setFeatureFlagMode(key, "OWNER_ONLY");
    assert.equal(changes.length, 2);
  } finally {
    prisma.$executeRaw = originalLock;
    prisma.featureFlagChange.create = originalCreate;
  }
});

test("page audits use the user display name and retain the release countdown semantics", async () => {
  usersById.set(6, { displayName: "Valentin", email: "valentin.yeo@gmail.com" });
  const actor = { userId: 6, source: "page" };
  const key = "htpr-6921-slack-marketplace";
  const released = await flags.setFeatureFlagMode(key, "EVERYONE", actor);
  assert.equal(released.lastChange.actorName, "Valentin");
  row.removalTaskId = 123;
  const again = await flags.setFeatureFlagMode(key, "EVERYONE", actor);
  assert.equal(changes.length, 1);
  assert.equal(again.releasedAt.getTime(), released.releasedAt.getTime());
  assert.equal(again.removalTaskId, 123);
  await flags.setFeatureFlagMode(key, "OFF", actor);
  const rereleased = await flags.setFeatureFlagMode(key, "EVERYONE", actor);
  assert.equal(rereleased.removalTaskId, null);
  assert.equal(changes.length, 3);
});

test("a throwing verifier prevents flag reads, audits and upsert after the advisory lock", async (t) => {
  row = { mode: "OFF" };
  const order = [];
  const failure = new flags.FeatureFlagApprovalError("Approval invalid");
  t.mock.method(prisma, "$executeRaw", async () => { order.push("lock"); return 0; });
  const read = t.mock.method(prisma.featureFlag, "findUnique");
  const audit = t.mock.method(prisma.featureFlagChange, "create");
  const upsert = t.mock.method(prisma.featureFlag, "upsert");
  await assert.rejects(flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "EVERYONE", { userId: 6, source: "api" }, async (tx) => {
    assert.equal(tx, prisma);
    order.push("verify");
    throw failure;
  }), (error) => error === failure);
  assert.deepEqual(order, ["lock", "verify"]);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(audit.mock.callCount(), 0);
  assert.equal(upsert.mock.callCount(), 0);
  assert.equal(row.mode, "OFF");
});

test("a successful verifier runs before the flag read and upsert", async (t) => {
  const order = [];
  const originalRead = prisma.featureFlag.findUnique;
  const originalUpsert = prisma.featureFlag.upsert;
  t.mock.method(prisma, "$executeRaw", async () => { order.push("lock"); return 0; });
  t.mock.method(prisma.featureFlag, "findUnique", async (args) => { order.push("read"); return originalRead(args); });
  t.mock.method(prisma.featureFlag, "upsert", async (args) => { order.push("upsert"); return originalUpsert(args); });
  const changed = await flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "OFF", undefined, async (tx) => {
    assert.equal(tx, prisma);
    order.push("verify");
  });
  assert.deepEqual(order, ["lock", "verify", "read", "upsert"]);
  assert.equal(changed.mode, "OFF");
});

test("audit failure prevents the mode write", async () => {
  row = { mode: "OFF" };
  auditFails = true;
  await assert.rejects(flags.setFeatureFlagMode("htpr-6921-slack-marketplace", "EVERYONE", { userId: 6, source: "page" }), /audit unavailable/);
  assert.equal(row.mode, "OFF");
});

test("listing uses one latest-per-key audit query with agent, display name and email fallback", async () => {
  const keys = ["htpr-6921-slack-marketplace", "legacy-second", "legacy-third"];
  listedRows = keys.map((key) => ({ key, mode: "OFF" }));
  usersById.set(7, { displayName: "Page owner", email: "page@example.test" });
  changes = [
    { id: 4, key: keys[0], oldMode: "EVERYONE", newMode: "OFF", userId: 6, agentName: "Runner 3", reason: "https://app.hypertask.ai/detail/project-4060/215", createdAt: new Date("2026-10-12T14:05:00Z") },
    { id: 3, key: keys[0], oldMode: null, newMode: "EVERYONE", userId: 6, agentName: "Old runner", reason: null, createdAt: new Date("2026-10-12T14:05:00Z") },
    { id: 2, key: keys[1], oldMode: null, newMode: "OFF", userId: 7, agentName: null, reason: null, createdAt: new Date() },
    { id: 1, key: keys[2], oldMode: "OWNER_ONLY", newMode: "OFF", userId: 6, agentName: null, reason: null, createdAt: new Date() },
  ];
  const listed = await flags.listFeatureFlagModes({ includeLastChange: true });
  assert.equal(changeQueries.length, 1);
  assert.deepEqual(changeQueries[0].distinct, ["key"]);
  assert.deepEqual(changeQueries[0].orderBy, [{ key: "asc" }, { id: "desc" }]);
  assert.deepEqual(listed.find(({ key }) => key === keys[0]).lastChange, {
    oldMode: "EVERYONE", newMode: "OFF", actorName: "Runner 3", reason: changes[0].reason, createdAt: changes[0].createdAt,
  });
  assert.equal(listed.find(({ key }) => key === keys[1]).lastChange.actorName, "Page owner");
  assert.equal(listed.find(({ key }) => key === keys[2]).lastChange.actorName, "valentin.yeo@gmail.com");
  assert.equal(listed.find(({ key }) => !keys.includes(key)).lastChange, null);
});

test("listing skips audit queries unless lastChange is explicitly requested", async () => {
  for (const options of [{}, { includeTicketTitles: true }, { includeLastChange: false }]) {
    const listed = await flags.listFeatureFlagModes(options);
    assert.equal(changeQueries.length, 0);
    assert.equal(listed.some((row) => Object.hasOwn(row, "lastChange")), false);
  }
});

test("stored modes override registry defaults for declared and legacy keys in every reader", async () => {
  for (const key of ["htpr-6921-slack-marketplace", "legacy-stored"]) {
    for (const mode of ["OFF", "OWNER_ONLY", "OWNER_AND_QA", "EVERYONE"]) {
      row = { key, mode };
      listedRows = [row];
      assert.equal((await flags.listFeatureFlagModes()).find(entry => entry.key === key).mode, mode);
      assert.deepEqual(await flags.featureFlagCandidateUserIds(key),
        mode === "EVERYONE" ? null : mode === "OFF" ? [] : mode === "OWNER_ONLY" ? [6] : [6, 985]);
      for (const id of [6, 985, 7]) {
        const expected = flags.featureFlagModeEnabled(mode, id === 6, id === 985);
        assert.equal(await flags.isFeatureEnabled(key, id), expected, `${key}: ${mode}: ${id}`);
        assert.equal((await flags.featureFlagsForUser(id))[key], expected, `${key}: ${mode}: ${id}`);
      }
    }
  }
});

test("search layout is permanent and no longer registered", async () => {
  const key = ["htpr", "6865", "search", "layout"].join("-");
  const identifier = ["HTPR", "6865", "SEARCH", "LAYOUT", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(definition => definition.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("agent nudge is permanent and no longer registered", async () => {
  const key = ["htpr", "7027", "agent", "nudge", "email"].join("-");
  const identifier = ["HTPR", "7027", "AGENT", "NUDGE", "EMAIL", "FLAG"].join("_");
  assert.equal(flags[identifier], undefined);
  assert.equal(definitions.some(definition => definition.key === key), false);
  assert.equal((await flags.listFeatureFlagModes()).some(entry => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("server description in the first page load is permanent and no longer registered", async () => {
  const key = "htpr-7367-server-description-first";
  assert.equal(flags.HTPR_7367_SERVER_DESCRIPTION_FIRST_FLAG, undefined);
  assert.equal(definitions.some((definition) => definition.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  const snapshot = require("../e2e/smoke/production-flag-modes.json");
  assert.equal(Object.hasOwn(snapshot.modes, key), false);
});

test("internal team saved plan stays on for old tabs and the stored switch is gone", async () => {
  const key = "htpr-7852-internal-team-saved-plan";
  assert.equal(flags.HTPR_7852_INTERNAL_TEAM_SAVED_PLAN_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261122140000_drop_htpr_7852_internal_team_saved_plan_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  for (const userId of [6, 985, 42]) {
    assert.equal(await flags.isFeatureEnabled(key, userId), false);
    assert.equal((await flags.featureFlagsForUser(userId))[key], true);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "OFF"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
});

test("the Free 2 GB storage cap stays on and its stored EVERYONE row stays for rollback", async () => {
  const key = "htpr-7924-free-storage-2gb";
  assert.equal(flags.HTPR_7924_FREE_STORAGE_2GB_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.existsSync(path.join(root, "src/prisma/migrations/20261122150000_drop_htpr_7924_free_storage_2gb_flag")), false);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  assert.equal(fs.readFileSync(path.join(root, "src/lib/planLimits.ts"), "utf8").includes(key), false);
  for (const mode of ["EVERYONE", "OFF"]) {
    listedRows = [{ key, mode, updatedAt: new Date() }];
    assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
    for (const userId of [6, 985, 42]) {
      assert.equal(await flags.isFeatureEnabled(key, userId), false);
      assert.equal((await flags.featureFlagsForUser(userId))[key], true);
    }
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "OFF"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
});

test("the Free 25 MB file limit stays on and its safety switch is retired", async () => {
  const key = "htpr-7924-free-file-25mb";
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261203001200_htpr_9569_drop_expired_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  assert.equal(fs.readFileSync(path.join(root, "src/lib/planLimits.ts"), "utf8").includes(key), false);
  listedRows = [{ key, mode: "OFF", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  for (const userId of [6, 985, 42]) {
    assert.equal(await flags.isFeatureEnabled(key, userId), false);
    assert.equal((await flags.featureFlagsForUser(userId))[key], true);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "OFF"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
});

test("Ctrl+K ellipsis flag is retired and the placeholder stays on for old tabs", async () => {
  const key = "htpr-7871-ctrlk-ellipsis";
  assert.equal(flags.HTPR_7871_CTRLK_ELLIPSIS_FLAG, undefined);
  assert.equal(definitions.some((entry) => entry.key === key), false);
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has(key), true);
  assert.equal(fs.readFileSync(path.join(root, "src/prisma/migrations/20261115120000_drop_htpr_7871_ctrlk_ellipsis_flag/migration.sql"), "utf8"),
    `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`);
  assert.equal(fs.existsSync(path.join(root, "e2e/smoke/flag-modes", `${key}.json`)), false);
  assert.equal(Object.hasOwn(require("../e2e/smoke/production-flag-modes.json").modes, key), false);
  listedRows = [{ key, mode: "EVERYONE", updatedAt: new Date() }];
  assert.equal((await flags.listFeatureFlagModes()).some((entry) => entry.key === key), false);
  for (const userId of [6, 985, 42]) {
    assert.equal(await flags.isFeatureEnabled(key, userId), false);
    assert.equal((await flags.featureFlagsForUser(userId))[key], true);
  }
  await assert.rejects(flags.setFeatureFlagMode(key, "EVERYONE"), /Unknown feature flag/);
  await assert.rejects(flags.setFeatureFlagKeep(key, true), /Unknown feature flag/);
  listedRows = [];
});

for (const [key, risk] of [
  ["htpr-7980-stripe-portal-billing", "money"],
  ["yper4-651-self-follow-quiet", "customer-email"],
]) {
  test(`owner-authorized changes support all modes for ${risk}`, async () => {
    assert.equal(definitions.find((definition) => definition.key === key).releaseRisk.highRisk, risk);
    const actor = { userId: 6, agentId: "lead", source: "api" };
    for (const mode of ["OWNER_ONLY", "OWNER_AND_QA", "EVERYONE", "OFF"]) {
      const changed = await flags.setFeatureFlagMode(key, mode, actor, async () => {});
      assert.equal(changed.mode, mode);
    }
  });
}
