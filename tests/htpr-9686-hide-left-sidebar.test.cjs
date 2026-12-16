const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const sidebar = loadModule("src/lib/leftSidebar.ts");

test("Cmd+\\ on Mac and Ctrl+\\ elsewhere toggle the sidebar, nothing else does", () => {
  const key = { code: "Backslash", key: "\\", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false };
  const ctrl = { ...key, ctrlKey: true };
  assert.equal(sidebar.isLeftSidebarShortcut(ctrl, false), true);
  assert.equal(sidebar.isLeftSidebarShortcut({ ...key, metaKey: true }, true), true);
  assert.equal(sidebar.isLeftSidebarShortcut({ ...key, metaKey: true }, false), false);
  assert.equal(sidebar.isLeftSidebarShortcut(ctrl, true), false);
  assert.equal(sidebar.isLeftSidebarShortcut(key, false), false);
  for (const extra of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { code: "BracketLeft", key: "[" }]) {
    assert.equal(sidebar.isLeftSidebarShortcut({ ...ctrl, ...extra }, false), false);
  }
});

test("hidden only with the flag on and a saved hidden choice; Off keeps today's rail widths", () => {
  assert.equal(sidebar.isLeftSidebarHidden(true, true), true);
  for (const saved of [false, null, undefined]) assert.equal(sidebar.isLeftSidebarHidden(true, saved), false);
  assert.equal(sidebar.isLeftSidebarHidden(false, true), false);
  assert.equal(sidebar.appShellRailWidth(false, false), "48px");
  assert.equal(sidebar.appShellRailWidth(false, true), "130px");
  assert.equal(sidebar.appShellRailWidth(true, true), "0px");
  assert.equal(sidebar.leftSidebarCommandName(false), "Hide left sidebar");
  assert.equal(sidebar.leftSidebarCommandName(true), "Show left sidebar");
});

test("the API saves the choice only while the flag is on for that person", () => {
  const route = read("src/app/api/users/preferences/route.ts");
  assert.match(route, /typeof body\.leftSidebarHidden !== "boolean"/);
  assert.match(route, /if \(await isFeatureEnabled\(HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG, user\.id\)\) \{\s*data\.leftSidebarHidden = body\.leftSidebarHidden;/);
});

function sidebarHook({ saved = false, enabled = true } = {}) {
  const requests = [];
  let data = { leftSidebarHidden: saved };
  const { useLeftSidebarHidden } = loadModule("src/hooks/General/useLeftSidebarHidden.ts", {
    react: { useCallback: (fn) => fn, useRef: (current) => ({ current }), useEffect: () => {} },
    "@tanstack/react-query": {
      useQueryClient: () => ({ getQueryData: () => data, setQueryData: (_key, update) => { data = update(data); } }),
    },
    "@/hooks/useFlag": { useFlag: () => enabled },
    "@/hooks/General/useGetUserPreferences": {
      USER_PREFERENCES_QUERY_KEY: ["user-preferences"],
      useGetUserPreferences: () => ({ data, dataUpdatedAt: 0 }),
    },
  });
  const fetch = (url, init) =>
    new Promise((respond) => requests.push({ url, method: init.method, body: JSON.parse(init.body), respond }));
  return { hook: useLeftSidebarHidden(), requests, fetch, saved: () => data.leftSidebarHidden };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function withFetch(fetch, run) {
  const original = global.fetch;
  global.fetch = fetch;
  try {
    await run();
  } finally {
    global.fetch = original;
  }
}

test("rapid toggles save one at a time, in order, and the last choice wins", async () => {
  const state = sidebarHook();
  await withFetch(state.fetch, async () => {
    state.hook.toggle();
    const done = state.hook.toggle();
    await settle();
    assert.equal(state.saved(), false);
    assert.deepEqual(state.requests.map(({ url, method, body }) => [url, method, body]), [
      ["/api/users/preferences", "POST", { leftSidebarHidden: true }],
    ]);
    state.requests[0].respond({ ok: true });
    await settle();
    assert.deepEqual(state.requests.map(({ body }) => body.leftSidebarHidden), [true, false]);
    state.requests[1].respond({ ok: true });
    await done;
    assert.equal(state.saved(), false);
  });
});

test("a rejected save rolls back to the last confirmed choice, not the optimistic one", async () => {
  const state = sidebarHook();
  await withFetch(state.fetch, async () => {
    state.hook.toggle();
    await settle();
    state.requests[0].respond({ ok: true });
    await settle();
    const done = state.hook.toggle();
    assert.equal(state.saved(), false);
    await settle();
    state.requests[1].respond({ ok: false, status: 500 });
    await done;
    assert.equal(state.saved(), true);
  });
});

test("an older failed save never overrides a newer toggle, and the last failure falls back to the confirmed choice", async () => {
  const state = sidebarHook();
  await withFetch(state.fetch, async () => {
    state.hook.toggle();
    state.hook.toggle();
    const done = state.hook.toggle();
    await settle();
    state.requests[0].respond({ ok: false, status: 503 });
    await settle();
    assert.equal(state.saved(), true);
    state.requests[1].respond({ ok: false, status: 503 });
    await settle();
    state.requests[2].respond({ ok: false, status: 503 });
    await done;
    assert.equal(state.saved(), false);
  });
});

test("the hidden left sidebar reveal button sits in the top-left corner, mirroring the AI chat reopen arrow", () => {
  const rail = read("src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx");
  const chat = read("src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx");
  assert.match(chat, /className="group fixed right-1 top-2 z-sticky flex h-\[20px\] items-center justify-center text-text-light-gray hover:text-white-black/);
  assert.match(rail, /className="group fixed left-1 top-2 z-sticky flex max-md:hidden h-\[20px\] items-center justify-center text-text-light-gray hover:text-white-black/);
  assert.match(rail, /<ChevronRight size=\{16\} strokeWidth=\{1\.75\} className=\{defaultIconClass\} \/><IconoirNavArrowRight size=\{16\} strokeWidth=\{1\.75\} className=\{graphite2IconClass\} \/>/);
  assert.doesNotMatch(rail, /top-1\/2/);
  assert.doesNotMatch(rail, /opacity-50/);
});

test("flag off never writes and keeps a saved hidden choice from hiding the rail", async () => {
  const state = sidebarHook({ saved: true, enabled: false });
  await withFetch(state.fetch, async () => {
    assert.equal(state.hook.hidden, false);
    await state.hook.toggle();
    assert.deepEqual(state.requests, []);
    assert.equal(state.saved(), true);
  });
});
