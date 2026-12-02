const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { QueryClient } = require("@tanstack/react-query");
const { loader, React, root } = require("./helpers/htpr-7260-ui.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const parts = loader()("src/lib/kanban/cardParts.ts");
const { CommandMode } = require("jiti")(__filename, { interopDefault: true, alias: { "@": path.join(root, "src") } })(path.join(root, "src/models/enums.ts"));
const cn = loader({
  "@/lib/constants/APIRouteConstants": {},
  "@/lib/realtime/client": {},
  "../api/global": {},
})("src/utils/undoActions/helperFuncs.ts").cn;
const empty = () => null;
const partKeys = ["people", "ticketNumber", "inboxIcon", "comments", "subTasks", "priority", "size", "dueDate", "tags", "staleness", "blockedEdge"];

const defaultOn = ["people", "ticketNumber", "inboxIcon", "tags"];

test("no saved setting, or junk, keeps People, number, inbox icon and tags on", () => {
  assert.deepEqual(parts.CARD_PARTS.map(({ key }) => key), partKeys);
  for (const raw of [undefined, null, "all", [], 3]) {
    const shown = parts.parseCardParts(raw);
    assert.deepEqual(partKeys.filter((key) => shown[key]).sort(), [...defaultOn].sort(), `raw ${JSON.stringify(raw)}`);
  }
  assert.ok(Object.entries(parts.parseCardParts({})).every(([key, shown]) => shown === (key === "people")), "legacy saved objects keep People visible");
  const allOff = parts.parseCardParts({ ...parts.EMPTY_CARD_PARTS, comments: true });
  assert.deepEqual(partKeys.filter((key) => allOff[key]), ["comments"], "saved choices beat the defaults");
  const saved = parts.parseCardParts({ priority: true, size: "yes", name: true });
  assert.deepEqual(Object.keys(saved), partKeys, "only known parts survive the parse");
  assert.equal(saved.priority, true);
  assert.equal(saved.size, false);
});

function renderCard({ saved, peopleEnabled = false }) {
  const seen = {};
  const capture = (name) => (props) => {
    seen[name] = props;
    return React.createElement("section", { "data-part": name }, props.staleClock ?? props.children);
  };
  const Card = loader({
    "@/hooks/useFlag": { useFlag: (key) => key === "htpr-9026-card-people" && peopleEnabled },
    "@/hooks/General/useCardParts": { useCardParts: () => parts.parseCardParts(saved) },
    "@/utils/undoActions/helperFuncs": { cn },
    "@/lib/flags/keys": {},
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getActiveStalenessFromProject: () => true },
    "./TaskDraggableContainer": { default: capture("container") },
    "./TaskTopRow": { default: capture("top") },
    "./TaskTagsRow": { default: capture("tags") },
    "./CardSubTasks": { default: capture("subTasks") },
    "./FlattenedParentTask": { default: empty },
  })("src/components/PageComponents/Kanban/KanbanTaskComponents/KanbanTaskCard.tsx").default;
  const task = {
    id: 1, projectId: 15, uniqueIndex: 1, title: "Name stays", ticketNumber: "HTPR-1",
    priority: { id: 1 }, estimate: { id: 2 }, dueDate: "2026-11-12", taskLabels: [{ id: 3, label: { value: "BUG" } }],
    subTasks: [{ id: 4 }], totalComments: 5, notifications: [{ seen: false }], _count: { notifications: 1 },
    blockingTasks: [{ id: 6 }], customFieldValues: [{ fieldId: "f", value: "3" }],
  };
  const blocker = { id: 9, displayName: "Valentin" };
  const html = renderToStaticMarkup(React.createElement(Card, {
    task, project: {}, currentSetting: "Card", assignedUsers: [{ id: 7 }], agentAssignees: [{ id: "agent-1" }], blockingUser: blocker,
    active: false, hover: false, hasDraft: false,
  }));
  return { html, seen, task, blocker };
}

test("no saved setting: name, people, number, inbox icon and tags show, nothing else", () => {
  const { html, seen, task, blocker } = renderCard({});
  assert.ok(html.includes("Name stays"));
  assert.deepEqual(seen.top.assignees, [{ id: 7 }]);
  assert.equal(seen.top.ticketNumber, "HTPR-1");
  assert.equal(seen.top.countNotifications, 1);
  assert.equal(seen.top.notifications, task.notifications);
  assert.equal(seen.top._count, undefined);
  assert.equal(seen.top.countSubtasks, 0);
  assert.equal(seen.subTasks.subTasks, undefined);
  assert.equal(seen.tags.priority, undefined);
  assert.equal(seen.tags.estimate, undefined);
  assert.equal(seen.tags.dueDate, undefined);
  assert.equal(seen.tags.taskLabels, task.taskLabels);
  assert.deepEqual(seen.tags.task.blockingTasks, []);
  assert.equal(seen.tags.task.customFieldValues, task.customFieldValues);
  assert.notEqual(seen.tags.blockingUser, blocker);
  assert.equal(seen.container.blocked, false);
  assert.ok(!html.includes("in column"), "no staleness line");
});

test("every part saved off: the card keeps only name and people", () => {
  const { html, seen } = renderCard({ saved: parts.EMPTY_CARD_PARTS });
  assert.ok(html.includes("Name stays"));
  assert.deepEqual(seen.top.assignees, [{ id: 7 }]);
  assert.equal(seen.top.ticketNumber, "");
  assert.equal(seen.top.countNotifications, 0);
  assert.deepEqual(seen.top.notifications, []);
  assert.deepEqual(seen.tags.taskLabels, []);
  assert.deepEqual(seen.tags.task.customFieldValues, []);
});

test("switching a part on shows only that part", () => {
  const { seen, task } = renderCard({ saved: { priority: true, ticketNumber: true, blockedEdge: true } });
  assert.equal(seen.tags.priority, task.priority);
  assert.equal(seen.top.ticketNumber, "HTPR-1");
  assert.equal(seen.container.blocked, true);
  assert.deepEqual(seen.tags.task.blockingTasks, task.blockingTasks);
  assert.equal(seen.tags.estimate, undefined);
  assert.deepEqual(seen.tags.taskLabels, []);
});

const jiti = require("jiti")(path.join(root, "tests/board-menu-entry.cjs"), {
  interopDefault: true,
  alias: { "@": path.join(root, "src") },
});
const commands = () => ({
  ...jiti(path.join(root, "src/components/Modals/commands/HTC/AllCommands.ts")),
  ...jiti(path.join(root, "src/components/Modals/commands/HTC/cardSettingsCommand.ts")),
});
const names = (group) => group.commandLists.map((command) => command.name);

test("Ctrl+K on the board: Card settings sits right under Board settings with no typing", () => {
  const { getAllCommands, getBoardMenuCommands, withCardSettingsCommand } = commands();
  const groups = getAllCommands({ context: "Kanban" });
  assert.equal(withCardSettingsCommand(groups, null), groups, "flag off leaves the palette untouched");
  const kanban = withCardSettingsCommand(groups, "Kanban");
  const board = kanban.find((group) => group.group === "Board");
  assert.deepEqual(names(board).slice(0, 2), ["Board settings", "Card settings"]);
  assert.equal(kanban.flatMap((group) => group.commandLists).filter((command) => command.key === "boardSettings").length, 1);
  const menu = getBoardMenuCommands(kanban)[0];
  assert.deepEqual(names(menu).slice(0, 2), ["Board settings", "Card settings"]);
  const card = board.commandLists[1];
  assert.deepEqual([card.commandMode, card.payload], [CommandMode.Setting, "card-settings"]);
  assert.deepEqual(names(getBoardMenuCommands(groups)[0]).slice(0, 2), ["Board settings", "Sort board"], "flag off board menu unchanged");
  const elsewhere = withCardSettingsCommand(getAllCommands({ context: "Others" }), "Others").flatMap(names);
  assert.equal(elsewhere[elsewhere.indexOf("Board settings") + 1], "Card settings");
});

test("a frequently used Board settings does not move or duplicate Card settings", () => {
  const { getAllCommands, withCardSettingsCommand } = commands();
  const groups = getAllCommands({ context: "Kanban" });
  const boardSettings = groups.flatMap((group) => group.commandLists).find((command) => command.key === "boardSettings");
  const frequent = { group: "Frequently used", commandLists: [{ ...boardSettings, frequency: 4 }] };
  const kanban = withCardSettingsCommand([frequent, ...groups], "Kanban");
  assert.deepEqual(names(kanban[0]), ["Board settings"], "shortcut group untouched");
  assert.deepEqual(names(kanban.find((group) => group.group === "Board")).slice(0, 2), ["Board settings", "Card settings"]);
  assert.ok(!names(kanban.find((group) => group.group === "Help")).includes("Board settings"));
  const others = withCardSettingsCommand([frequent, ...getAllCommands({ context: "Others" })], "Others");
  assert.deepEqual(names(others[0]), ["Board settings"]);
  assert.equal(others.flatMap(names).filter((name) => name === "Card settings").length, 1);
});

test("Card settings is a Profile section made only of switches, one per part", () => {
  const nav = loader({
    "next/navigation": {}, nookies: {}, "@/lib/state": {}, "@/store": {}, "@/lib/demo/isGuestClient": {},
    "@tanstack/react-query": {}, "react-hot-toast": {}, "@/lib/searchArchive": {},
    "@/utils/api/global/apiHelpers/getAllProjectsMinimal": {},
  })("src/components/Modals/Settings/settingsNavigation.ts");
  assert.equal(nav.getSettingsTabForSection("card-settings").id, "profile");
    const Section = loader({
      "@/hooks/useFlag": { useFlag: () => false },
      "@/hooks/General/useCardParts": { useCardParts: () => parts.parseCardParts({ tags: true }), useSetCardPart: () => () => {} },
      "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
      "@/utils/undoActions/helperFuncs": { cn },
    })("src/components/Modals/Settings/CardSettingsSection.tsx").default;
  const html = renderToStaticMarkup(React.createElement(Section));
  assert.ok(html.includes("Only affects you. Every board."));
  const switches = [...html.matchAll(/<button[^>]*role="switch"[^>]*>/g)].map(([tag]) => tag);
  assert.equal(switches.length, 12);
  assert.ok(switches.slice(0, 2).every((tag) => / disabled=""/.test(tag)), "name and people are always shown");
  const states = [...html.matchAll(/aria-checked="(true|false)"[^>]*aria-label="([^"]+)"/g)].map(([, on, label]) => [label, on]);
  assert.deepEqual(states.slice(2).filter(([, on]) => on === "true"), [["Tags", "true"]]);
});

function preferencesApi() {
  const saved = {};
  const writes = [];
  const cache = new Map();
  const prisma = { userSetting: {
    findUnique: async ({ select }) => {
      assert.equal(select.cardParts, true);
      return { ...saved };
    },
    update: async (args) => {
      writes.push(args);
      assert.equal(args.select.cardParts, true);
      Object.assign(saved, args.data);
      return { ...saved };
    },
    updateMany: async () => ({ count: 0 }),
  } };
  const redis = { getRedis: async () => ({ get: async (key) => cache.get(key) ?? null, setex: async (key, _ttl, value) => { cache.set(key, value); } }) };
  const controller = loadModule("src/utils/controllers/users/fetch_preferences.ts", {
    "@/lib/ai/htpr7038ModelReset": { ensureHtpr7038ModelReset: async () => "disabled" },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/redis": redis,
  });
  const route = loadModule("src/app/api/users/preferences/route.ts", {
    "@/lib/flags/definitions/htpr-7650-ai-chat-open-switches": {},
    "@/lib/aiChat/autoOpenPreferences": { AI_CHAT_AUTO_OPEN_KEYS: [] },
    "@/lib/ai/htpr7038ModelReset": { ensureHtpr7038ModelReset: async () => "disabled" },
    "@/lib/mcp/readJsonBody": { readJsonBody: async (request) => ({ ok: true, body: await request.json() }) },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => null },
    "@/lib/flags": { isFeatureEnabled: async () => false },
    "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "next/headers": { cookies: async () => ({ get: () => ({ value: '{"id":7}' }) }) },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@prisma/client": {},
    "@/utils/controllers/users/fetch_preferences": controller,
    "@/lib/aiModelPreferences": {},
    "@/lib/aiModelOptions": {},
    "@/utils/helperFunctions/sanitizeRichHtml": {},
    "@/lib/dictationProvider": {},
    "@/lib/configs/boardSortMode.config": {},
    "@/lib/flags/definitions/htpr-7649-sidebar-view-saved": {},
    "@/lib/configs/allTasks.config": {},
    "@/models/Calendar/model": {},
  });
  return { writes, post: (body) => route.POST({ json: async () => body }), get: () => route.GET({}) };
}

test("a switched part persists: POST saves it and a fresh read brings it back", async () => {
  const api = preferencesApi();
  const before = await api.get();
  assert.deepEqual(parts.parseCardParts(before.body.settings.cardParts), parts.DEFAULT_CARD_PARTS);
  const next = { ...parts.EMPTY_CARD_PARTS, comments: true };
  const saved = await api.post({ cardParts: next });
  assert.equal(saved.status, 200);
  assert.deepEqual(api.writes[0].data, { cardParts: next });
  const after = await api.get();
  assert.equal(parts.parseCardParts(after.body.settings.cardParts).comments, true);
  for (const bad of ["all", [], { comments: "yes" }, null]) {
    assert.equal((await api.post({ cardParts: bad })).status, 400);
  }
  assert.equal(api.writes.length, 1);
});

test("toggling a switch updates the board at once and posts the whole card setting", async () => {
  const client = new QueryClient();
  client.setQueryData(["user-preferences"], { playGifs: true });
  const posts = [];
  const { useSetCardPart } = loader({
    "@tanstack/react-query": { useQueryClient: () => client },
    axios: { __esModule: true, default: { post: async (url, body) => { posts.push([url, body]); } } },
    "@/hooks/General/useGetUserPreferences": { USER_PREFERENCES_QUERY_KEY: ["user-preferences"], useGetUserPreferences: () => ({}) },
  })("src/hooks/General/useCardParts.ts");
  const pending = useSetCardPart(parts.DEFAULT_CARD_PARTS)("dueDate", true);
  assert.equal(client.getQueryData(["user-preferences"]).cardParts.dueDate, true, "optimistic before the save returns");
  await pending;
  assert.deepEqual(posts, [["/api/users/preferences", { cardParts: { ...parts.DEFAULT_CARD_PARTS, dueDate: true } }]]);
});

test("People off hides both assignee kinds in both rows, without hiding the name or tags", () => {
  const { html, seen, task } = renderCard({ peopleEnabled: true, saved: { people: false, tags: true } });
  assert.ok(html.includes("Name stays"));
  assert.deepEqual(seen.top.assignees, []);
  assert.deepEqual(seen.top.agentAssignees, []);
  assert.deepEqual(seen.tags.agents, []);
  assert.equal(seen.tags.taskLabels, task.taskLabels);
});

test("People stays visible for legacy preferences, enabled choices and the People flag off", () => {
  for (const options of [
    { peopleEnabled: true, saved: { tags: true } },
    { peopleEnabled: true, saved: { people: true } },
    { peopleEnabled: false, saved: { people: false } },
  ]) {
    const { seen } = renderCard(options);
    assert.deepEqual(seen.top.assignees, [{ id: 7 }]);
    assert.deepEqual(seen.top.agentAssignees, [{ id: "agent-1" }]);
    assert.deepEqual(seen.tags.agents, [{ id: "agent-1" }]);
  }
});

test("People false survives saving and a fresh preference read, then can be restored", async () => {
  const api = preferencesApi();
  for (const people of [false, true]) {
    const next = { ...parts.DEFAULT_CARD_PARTS, people };
    assert.equal((await api.post({ cardParts: next })).status, 200);
    assert.equal(parts.parseCardParts((await api.get()).body.settings.cardParts).people, people);
  }
});
