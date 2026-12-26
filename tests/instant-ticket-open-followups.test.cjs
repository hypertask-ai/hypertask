const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const ts = require("typescript");
const { QueryClient } = require("@tanstack/react-query");
const { loadModule, loadSource } = require("./helpers/loadModule.cjs");
const root = path.resolve(__dirname, "..");
const cache = require("jiti").createJiti(__filename, { alias: { "@": path.join(root, "src") } })(path.join(root, "src/lib/navigation/cachedTaskDetail.ts"));
const navigationPath = "src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx";
const task = { id: 42, projectId: 7049, uniqueIndex: 31, status: "Normal", title: "Cached title", description_: { content: "Cached body" } };
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
function load(file, mocks) {
  const stubs = new Proxy(mocks, {
    has(target, name) { assert.ok(Object.hasOwn(target, name), `Unexpected dependency: ${String(name)}`); return true; },
    get: (target, name) => target[name],
  });
  return loadModule(file, stubs);
}
function domFixture(t) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project?id=7049" });
  const names = ["window", "document", "Event", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = Object.fromEntries(names.map((name) => [name, global[name]]));
  Object.assign(global, { window: dom.window, document: dom.window.document, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  window.scrollTo = () => {};
  window.requestAnimationFrame = () => 1;
  window.cancelAnimationFrame = () => {};
  t.after(() => { for (const name of names) global[name] = previous[name]; dom.window.close(); });
  return dom;
}
function navigationMocks(client, pathname, react = React) {
  return {
    "react-dom": require("react-dom"),
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "next/navigation": { usePathname: () => pathname(), useRouter: () => ({ replace: () => assert.fail("cached navigation must not request a server route") }) },
    "@tanstack/react-query": { useQueryClient: () => client },
    "@/lib/state": { useRecoilValue: () => ({ id: 985 }) },
    "@/store": { currentUserAtom: {} },
    "@/hooks/Task Detail/useTicketShell": { loadTicketShell: async () => {}, useTicketHydrated: () => false, useTicketShell: () => undefined },
    "@/components/Modals/SwipeUnread/EmbeddedTaskDetail": { __esModule: true, default: ({ initialTask }) => React.createElement("article", { id: "ticket" }, initialTask.title, initialTask.description_.content) },
    "@/lib/navigation/cachedTaskDetail": cache,
    "@/lib/analytics/productPerformance": { PRODUCT_PERFORMANCE_READY_EVENT: "hypertask:product-performance-ready" },
    "@/utils/helperFunctions/helperFunctions": { returnIfModalOrInputActive: () => false },
    "@/lib/constants/constants": { REACT_QUERY_KEYS: { uploadStates: ["Uploading_States"] } },
  };
}

test("navigation: back restores board rows and forward restores the cached detail even while Next's pathname is stale", async (t) => {
  domFixture(t);
  const client = new QueryClient();
  t.after(() => client.clear());
  let nextPath = "/project";
  const Navigation = load(navigationPath, navigationMocks(client, () => nextPath)).default;
  const renderer = createRoot(document.getElementById("root"));
  const board = React.createElement("ul", { id: "board" }, React.createElement("li", null, "Board row"));
  await React.act(async () => renderer.render(React.createElement(Navigation, { accountId: 985 }, board)));
  assert.match(document.body.textContent, /Board row/);
  await React.act(async () => {
    assert.equal(cache.openCachedTaskDetail({ queryClient: client, accountId: 985, projectId: 7049, uniqueIndex: 31, href: "/detail/project-7049/31", task }), true);
    nextPath = "/detail/project-7049/31";
    renderer.render(React.createElement(Navigation, { accountId: 985 }, board));
  });
  assert.match(document.body.textContent, /Cached titleCached body/);
  assert.equal(document.querySelector("#board"), null);
  const traverse = async (method) => React.act(async () => {
    await new Promise((resolve) => {
      window.addEventListener("popstate", resolve, { once: true });
      window.history[method]();
    });
  });
  await traverse("back");
  assert.equal(window.location.pathname, "/project");
  assert.equal(nextPath, "/detail/project-7049/31", "exercise the stale Next snapshot that caused the live bug");
  assert.equal(document.querySelector("#ticket"), null, "back must remove the detail independently of Next's source tree");
  assert.match(document.body.textContent, /Board row/);
  await traverse("forward");
  assert.equal(window.location.pathname, "/detail/project-7049/31");
  assert.match(document.body.textContent, /Cached titleCached body/);
  await traverse("back");
  assert.match(document.body.textContent, /Board row/);
  await React.act(async () => renderer.unmount());
});

test("navigation: server hydration ignores browser-only cached history", (t) => {
  domFixture(t);
  const client = new QueryClient();
  t.after(() => client.clear());
  client.setQueryData(cache.cachedTaskDetailKey(985, 42), task);
  window.history.replaceState({ cachedTaskDetail: { accountId: 985, taskId: 42, projectId: 7049, uniqueIndex: 31 } }, "", "/detail/project-7049/31");
  const Navigation = load(navigationPath, navigationMocks(client, () => "/detail/project-7049/31")).default;
  assert.equal(renderToString(React.createElement(Navigation, { accountId: 985 }, "Production route")), "Production route");
});

test("quiet: phone board placeholders reserve height but show no bars or pulse", () => {
  const source = ts.createSourceFile("section.tsx", read("src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = source.statements.find((statement) => ts.isVariableStatement(statement) && statement.declarationList.declarations.some((item) => item.name.getText(source) === "TaskSkeleton"));
  assert.ok(declaration);
  const exports = loadSource(`${declaration.getText(source)}\nexport default TaskSkeleton;`, {}, { tsx: true });
  const quiet = renderToString(React.createElement(exports.default));
  assert.match(quiet, /min-h-\[100px\]/);
  assert.doesNotMatch(quiet, /animate-pulse|bg-gray-300/);
});

test("quiet: contact hover waits for final content on detail routes, retaining explicit loading and errors", () => {
  let pathname = "/detail/project-7049/31";
  let query = { isFetching: true, isError: false };
  const noop = () => {};
  const pass = ({ children }) => children;
  const mocks = {
    react: React,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "@/components/Common/UserAvatar": { __esModule: true, default: () => null },
    "@/hooks/MultiPages/usePersonHovercard": { usePersonHovercard: () => query },
    "@/lib/agents/pageHref": { agentPageHref: () => null },
    "next/link": { __esModule: true, default: "a" },
    "next/navigation": { usePathname: () => pathname, useRouter: () => ({ replace: assert.fail }) },
    "@/lib/state": { useSetRecoilState: () => assert.fail },
    "@/store": {},
    "./TooltipPortal": { __esModule: true, default: pass },
    "@/hooks/useFlag": { useFlag: (key) => { if (["htpr-6950-tooltip-top-layer", "htpr-7518-agent-sidebar-chats"].includes(key)) return false; assert.fail(`Unexpected flag: ${key}`); } },
    "@/lib/flags/keys": { HTPR_7518_AGENT_SIDEBAR_CHATS_FLAG: "htpr-7518-agent-sidebar-chats" },
    "@floating-ui/react": { useFloating: () => ({ refs: { setFloating: noop, setReference: noop, domReference: { current: null } }, context: {}, floatingStyles: {} }), useInteractions: () => ({ getFloatingProps: (props) => props }), FloatingFocusManager: pass, FloatingPortal: pass },
    "lucide-react": { Check: () => null, Copy: () => null },
  };
  for (const name of ["offset", "flip", "shift", "useFocus", "useDismiss", "useRole"]) mocks["@floating-ui/react"][name] = noop;
  const loaded = load("src/components/Common/PersonHovercard.tsx", mocks);
  const Surface = loaded.PersonHovercardSurface;
  const props = { projectId: 7049, subject: { kind: "user", id: 985 }, externallyOpen: true };
  const render = (extra = {}) => renderToString(React.createElement(Surface, { ...props, ...extra }));
  const reference = React.createElement("span", null, "Contact");
  assert.equal(loaded.default({ ...props, children: reference }).props.quiet, true);
  assert.match(render({ quiet: false }), /Loading contact/, "exported callers can explicitly retain the legacy loading mode");
  assert.equal(render(), "", "no empty hovercard or loading text while fetching");
  pathname = "/project";
  assert.match(render(), /Loading contact/);
  pathname = "/detail/project-7049/31";
  query = { isFetching: false, isError: true };
  assert.match(render(), /Contact details unavailable/);
  query = { isFetching: false, isError: false, data: { kind: "user", id: 985, displayName: "QA contact" } };
  assert.match(render(), /QA contact/);
});

test("warm: a press loads the viewer once per visit on every connection and never without intent", async (t) => {
  domFixture(t);
  const client = new QueryClient();
  t.after(() => client.clear());
  let pathname = "/project";
  const effects = [], loaded = [], listeners = [];
  const addEventListener = document.addEventListener.bind(document);
  document.addEventListener = (type, listener, options) => {
    if (type === "pointerdown") listeners.push(options);
    addEventListener(type, listener, options);
  };
  const settle = () => new Promise(setImmediate);
  const press = () => document.getElementById("root").dispatchEvent(new Event("pointerdown", { bubbles: false }));
  const mocks = navigationMocks(client, () => pathname, {
    ...React, useMemo: (factory) => factory(), useRef: (initial) => ({ current: initial }), useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}], useEffect: (effect) => effects.push(effect), useSyncExternalStore: (subscribe, snapshot) => snapshot(),
  });
  const viewer = "@/components/Modals/SwipeUnread/EmbeddedTaskDetail";
  Object.defineProperty(mocks, viewer, { get: () => { loaded.push(viewer); return {}; } });
  const Navigation = load(navigationPath, mocks).default;
  const mount = (accountId = 985) => {
    effects.length = 0;
    Navigation({ accountId, children: "Board" });
    const cleanups = effects.map((effect) => effect()).filter(Boolean);
    return () => cleanups.forEach((cleanup) => cleanup());
  };
  for (const connection of [undefined, { saveData: true }, { effectiveType: "2g" }]) {
    Object.defineProperty(window.navigator, "connection", { configurable: true, value: connection });
    for (pathname of ["/project", "/inbox", "/my-tasks"]) {
      loaded.length = 0;
      const cleanup = mount();
      window.dispatchEvent(new Event("hypertask:product-performance-ready"));
      await settle();
      assert.deepEqual(loaded, [], "commit and readiness must not import viewer code");
      press(); press();
      await settle();
      assert.deepEqual(loaded, [viewer], "repeated presses share one warmup");
      cleanup();
      press();
      await settle();
      assert.deepEqual(loaded, [viewer], "cleanup removes the capture listener");
    }
  }
  assert.ok(listeners.length > 0 && listeners.every(options => options.capture === true && options.passive === true));
  loaded.length = 0;
  pathname = "/project";
  mount(null);
  press();
  pathname = "/settings";
  mount();
  press();
  await settle();
  assert.deepEqual(loaded, [], "ineligible routes and accounts do not register press warming");
});

test("cold click: the source page stays visible until the lazy viewer resolves, and back still works", async (t) => {
  domFixture(t);
  const client = new QueryClient();
  t.after(() => client.clear());
  let release;
  let imports = 0;
  const pending = Object.assign(new Promise(resolve => { release = resolve; }), { __esModule: true });
  const mocks = navigationMocks(client, () => "/project");
  const detail = mocks["@/components/Modals/SwipeUnread/EmbeddedTaskDetail"];
  Object.defineProperty(mocks, "@/components/Modals/SwipeUnread/EmbeddedTaskDetail", { get: () => { imports++; return pending; } });
  const Navigation = load(navigationPath, mocks).default;
  const renderer = createRoot(document.getElementById("root"));
  const board = React.createElement("ul", { id: "board" }, React.createElement("li", null, "Board row"));
  await React.act(async () => renderer.render(React.createElement(Navigation, { accountId: 985 }, board)));
  assert.equal(imports, 0, "initial render must not import the viewer");
  const originalBoard = document.querySelector("#board");
  await React.act(async () => cache.openCachedTaskDetail({ queryClient: client, accountId: 985, projectId: 7049, uniqueIndex: 31, href: "/detail/project-7049/31", task }));
  assert.equal(imports, 1, "an early click loads the viewer without idle warmup");
  assert.equal(document.querySelector("#board"), originalBoard, "loading must not remount the source page or replay its startup effects");
  assert.equal(document.body.textContent, "Board row", "no blank page, spinner or skeleton while loading");
  await React.act(async () => { release(detail); await pending; });
  assert.match(document.body.textContent, /Cached titleCached body/);
  await React.act(async () => {
    await new Promise(resolve => { window.addEventListener("popstate", resolve, { once: true }); window.history.back(); });
  });
  assert.equal(document.body.textContent, "Board row");
  await React.act(async () => renderer.unmount());
});


test("cold click: Back before the viewer import finishes does not reopen the ticket", async (t) => {
  domFixture(t);
  const client = new QueryClient();
  t.after(() => client.clear());
  let release;
  const pending = Object.assign(new Promise(resolve => { release = resolve; }), { __esModule: true });
  const mocks = navigationMocks(client, () => "/project");
  const detail = mocks["@/components/Modals/SwipeUnread/EmbeddedTaskDetail"];
  mocks["@/components/Modals/SwipeUnread/EmbeddedTaskDetail"] = pending;
  const Navigation = load(navigationPath, mocks).default;
  const renderer = createRoot(document.getElementById("root"));
  const board = React.createElement("div", { id: "board" }, "Board row");
  await React.act(async () => renderer.render(React.createElement(Navigation, { accountId: 985 }, board)));
  const originalBoard = document.querySelector("#board");
  await React.act(async () => cache.openCachedTaskDetail({ queryClient: client, accountId: 985, projectId: 7049, uniqueIndex: 31, href: "/detail/project-7049/31", task }));
  await React.act(async () => {
    await new Promise(resolve => { window.addEventListener("popstate", resolve, { once: true }); window.history.back(); });
  });
  await React.act(async () => { release(detail); await pending; });
  assert.equal(window.location.pathname, "/project");
  assert.equal(document.querySelector("#board"), originalBoard);
  assert.equal(document.querySelector("#ticket"), null, "a late import cannot undo Back");
  await React.act(async () => renderer.unmount());
});

test("warm: a cold desktop reaction chunk cannot delay the title/body or change its reserved layout", () => {
  const noop = () => null;
  const Header = load("src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/TopRow/DescriptionTopRight.tsx", {
    react: { __esModule: true, default: React, ...React },
    "react/jsx-runtime": require("react/jsx-runtime"),
    "next/dynamic": { __esModule: true, default: () => () => { throw new Promise(() => {}); } },
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => ({ currentTask: { createdAt: "2026-10-02" } }) },
    "@/components/Common/RelativeTime": { __esModule: true, default: () => "Final timestamp" },
    "@/lib/contexts/TaskDetail/DescriptionProvider": { useDescriptionAndCommentsContext: () => ({}) },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/components/Common/AIWriterButton": { __esModule: true, default: noop },
    "@/components/Common/TimeTooltip": { __esModule: true, default: noop },
    "@/lib/flags/keys": require("./helpers/flag-files.cjs").load("src/lib/flags/keys.ts"),
    "@/hooks/useFlag": { useFlag: () => false },

  }).default;
  const render = () => renderToString(React.createElement(React.Suspense, { fallback: "Outer loading" },
    React.createElement("article", null, "Cached title and body", React.createElement(Header))));
  const quiet = render();
  assert.match(quiet, /Cached title and body/);
  assert.match(quiet, /Final timestamp/);
  assert.match(quiet, /h-\[14px\] w-\[14px\]/);
  assert.doesNotMatch(quiet, /Outer loading/);
});
