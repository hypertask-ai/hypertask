const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule, loadSource } = require("./helpers/loadModule.cjs");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { flushSync } = require("react-dom");
const { JSDOM } = require("jsdom");
const rq = require("@tanstack/react-query");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti").createJiti(__filename, { fsCache: false, interopDefault: true, jsx: true, alias: { "@": path.join(root, "src") } });
const flags = jiti(path.join(root, "src/lib/flags/keys.ts"));

const load = (rel, mocks) => {
  const guarded = new Proxy(mocks, {
    has(target, name) {
      assert.ok(Object.hasOwn(target, name), `Unexpected dependency: ${String(name)}`);
      return true;
    },
    get(target, name) {
      return target[name];
    },
    getOwnPropertyDescriptor(target, name) {
      return Object.hasOwn(target, name) ? { value: target[name], enumerable: true, configurable: true, writable: true } : undefined;
    },
  });
  return loadModule(rel, guarded);
};

const inView = { taskId: 77, taskProjectId: 5, sectionId: 9 };
const pickerFixture = (rel, writeName, axiosPath, responseData) => {
  const patches = [], refetches = [], posts = [];
  const write = async (body) => { posts.push(body); return { data: responseData }; };
  const mod = load(rel, {
    "@/hooks/useFlag": { useFlag: () => true },
    "@/lib/flags/keys": flags,
    "@/lib/api/typedClient": { [writeName]: write },
    "@/hooks/MultiPages/useUpdateTaskInBoards": { __esModule: true, default: () => ({ updateTaskInCache: (...args) => patches.push(args) }) },
    "@/hooks/MultiPages/useGetPriorityForTask": { useGetPriorityForTask: () => ({ data: undefined }) },
    "@/hooks/MultiPages/useGetEstimateForTask": { useGetEstimateForTask: () => ({ data: undefined }) },
    "@/lib/constants": { __esModule: true, default: { CommentsTQPrefixKey: "comments" } },
    "@/lib/constants/constants": {},
    "@/store": { inViewObjectAtom: "inView", currentProjectAtom: "project", calendarTaskFiltersAtom: "calendar" },
    "@tanstack/react-query": { useQueryClient: () => ({ refetchQueries: (q) => refetches.push(q.queryKey) }) },
    axios: { __esModule: true, default: { post: async (url, body) => { posts.push({ url, body }); return { data: responseData }; } } },
    "@/lib/state": { useRecoilValue: (atom) => (atom === "inView" ? inView : {}) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getActiveFiltersFromProject: () => ({ addedFilters: [] }) },
  });
  return { mod, patches, refetches, posts };
};

const priorityRow = { id: "p1", taskId: 77, projectId: 5, sectionId: 9, priority_index: 3, Priority_Value: "High" };
const sizeRow = { id: "e1", taskId: 77, projectId: 5, sectionId: 9, estimate_index: 4, estimate_value: "L" };

test("priority pick patches the board card with the saved row", async () => {
  const f = pickerFixture("src/hooks/MultiPages/Tasks/usePriorityModal.ts", "setTaskPriority", "/api/priority/setPriority", priorityRow);
  let closed;
  const { EnterOnClickHandler } = f.mod.usePriorityModal("Task", (v) => { closed = v; });
  await EnterOnClickHandler({ priority_index: 3, Priority_Value: "High" });
  assert.equal(closed, true);
  assert.deepEqual(f.patches, [[{ priority: priorityRow }, 77, 5, 9]]);
  assert.ok(!f.refetches.some((k) => k[0] === "projectsAll"), "no board refetch that could overwrite a later size or tag patch");
});

test("size pick patches the board card", async () => {
  const f = pickerFixture("src/hooks/MultiPages/Tasks/useEstimateModal.ts", "setTaskEstimate", "/api/estimate/setEstimate", sizeRow);
  const { EnterOnClickHandler } = f.mod.useEstimateModal("Task", () => {});
  await EnterOnClickHandler({ estimate_index: 4, estimate_value: "L" });
  assert.deepEqual(f.patches, [[{ estimate: sizeRow }, 77, 5, 9]]);
});

test("clearing priority or size removes it from the board card", async () => {
  const cleared = { message: "Successfully deleted" };
  const p = pickerFixture("src/hooks/MultiPages/Tasks/usePriorityModal.ts", "setTaskPriority", "", cleared);
  await p.mod.usePriorityModal("Task", () => {}).EnterOnClickHandler({ priority_index: 0, Priority_Value: "No Priority" });
  assert.deepEqual(p.patches, [[{ priority: undefined }, 77, 5, 9]]);
  const e = pickerFixture("src/hooks/MultiPages/Tasks/useEstimateModal.ts", "setTaskEstimate", "", cleared);
  await e.mod.useEstimateModal("Task", () => {}).EnterOnClickHandler({ estimate_index: 0, estimate_value: "No size" });
  assert.deepEqual(e.patches, [[{ estimate: undefined }, 77, 5, 9]]);
});

test("tag pick patches the board card in the open task's column", () => {
  const patches = [];
  const mod = load("src/app/detail/[...slug]/useTaskDetailNavigationActions.tsx", {
    "@/hooks/useFlag": { useFlag: () => true },
    "@/lib/flags/keys": flags,
    "@/lib/taskDetailReads": { refreshTaskDetailReadAfterWrite: () => {} },
    "@/lib/api/typedClient": {},
    "react-hot-toast": { __esModule: true, default: () => {} },
    "@/components/undoToast": {},
    "@/lib/configs/taskDetail.config": { __esModule: true, default: { queryKeys: { taskLabels: "labels" } } },
    "@/lib/constants/TaskDetail": {},
    "@/lib/constants": { __esModule: true, default: { CommentsTQPrefixKey: "comments" } },
  });
  const currentTask = { id: 77, projectId: 5, sectionId: 12 };
  const ctx = {
    currentTask, _parsedTask: { id: 77, projectId: 5, sectionId: 9 }, currentProject: { id: 5 },
    showCreateLabelModal: true, setShowCreateLabelModal: () => {}, updateActiveItemAndItemInView: () => {},
    queryClient: { prefetchQuery: () => {}, refetchQueries: () => {} },
    updateTaskInCache: (...args) => patches.push(args.slice(0, 4)),
  };
  const { toggleLabelModal } = mod.useTaskDetailNavigationActions(() => ctx);
  const labels = [{ id: 1, taskId: 77, labelId: "l", label: { value: "QA" } }];
  toggleLabelModal(labels, true, false);
  assert.deepEqual(patches, [[{ taskLabels: labels }, 77, 5, 12]]);
});

test("board return keeps the patched in-memory board over the older saved snapshot", () => {
  const { buildAuthorizedLocalPublication } = jiti(path.join(root, "src/hooks/Homepage/useSyncedBoardReadModel.ts"));
  const staleTask = { id: 77, title: "T", sectionId: 9, projectId: 5 };
  const patchedTask = { ...staleTask, priority: priorityRow, estimate: sizeRow, taskLabels: [{ id: 1, labelId: "l", label: { value: "QA" } }] };
  const current = { accountId: 985, dataOrigin: "network", index: 0, updatedProjects: [{ id: 5, title: "B", section: [], tasks: [patchedTask], sections: [] }], notificationsCount: { all: 0, unseen: 0 } };
  const payload = { project: { id: 5, title: "B", section: [] }, tasks: [staleTask], allViews: [] };
  const publication = buildAuthorizedLocalPublication({ accountId: 985, projectId: 5, authorizedProjectIds: [5], current, payload, keepHydratedCache: true });
  const task = publication.projectsData.updatedProjects[0].tasks.find((t) => t.id === 77);
  assert.equal(task.priority?.Priority_Value, "High");
  assert.equal(task.estimate?.estimate_value, "L");
  assert.equal(task.taskLabels?.length ?? 0, 1);
});

const recoveryHarness = () => {
  const { recoverAbortedProjectsAll, PROJECTS_ALL_QUERY_KEY } = jiti(path.join(root, "src/hooks/Homepage/useGetBoards.ts"));
  const client = new rq.QueryClient({ defaultOptions: { queries: { retry: false } } });
  const counter = { loads: 0 };
  const queryFn = () => { counter.loads++; return new Promise((resolve) => setTimeout(() => resolve({ load: counter.loads }), 5)); };
  client.setQueryData(PROJECTS_ALL_QUERY_KEY, { load: 0 });
  const observer = new rq.QueryObserver(client, { queryKey: PROJECTS_ALL_QUERY_KEY, queryFn, staleTime: 60_000 });
  const unsubscribe = observer.subscribe(() => {});
  const queue = [];
  const delays = [];
  const schedule = (fn, ms) => { queue.push(fn); delays.push(ms); };
  const step = async () => { queue.shift()(); await new Promise((r) => setTimeout(r, 20)); };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { recoverAbortedProjectsAll, PROJECTS_ALL_QUERY_KEY, client, counter, observer, queue, delays, schedule, step, settle, done: () => { unsubscribe(); client.clear(); } };
};

test("a board load aborted by a remount is reloaded once, never on top of a newer load", async () => {
  const h = recoveryHarness();
  assert.equal(h.counter.loads, 0);
  h.recoverAbortedProjectsAll(h.client, h.schedule, () => 0);
  await h.step();
  assert.equal(h.counter.loads, 0, "no reload in the same moment as the cancel");
  await h.step();
  assert.equal(h.counter.loads, 1, "the aborted load is replaced by one reload");
  assert.equal(h.client.getQueryData(h.PROJECTS_ALL_QUERY_KEY).load, 1);
  assert.deepEqual(h.delays, [0, 300], "the reload waits a 300 ms quiet window");
  assert.equal(h.queue.length, 0);
  void h.observer.refetch();
  h.recoverAbortedProjectsAll(h.client, h.schedule, () => 0);
  h.queue.shift()();
  h.queue.shift()();
  await h.settle();
  assert.equal(h.counter.loads, 2, "a load already running is left alone");
  assert.equal(h.queue.length, 0);
  h.done();
});

test("a cancelled load while a move mutation is pending does not reload until the mutation settles", async () => {
  const h = recoveryHarness();
  let finish;
  const move = new rq.MutationObserver(h.client, { mutationFn: () => new Promise((resolve) => { finish = resolve; }) });
  void move.mutate();
  assert.equal(h.client.isMutating(), 1);
  h.recoverAbortedProjectsAll(h.client, h.schedule, () => 0);
  await h.step();
  await h.step();
  await h.step();
  assert.equal(h.counter.loads, 0, "no reload while the move is pending");
  assert.equal(h.queue.length, 1, "the check is rescheduled");
  finish({ ok: true });
  await h.settle();
  assert.equal(h.client.isMutating(), 0);
  await h.step();
  assert.equal(h.counter.loads, 1, "one reload once the move has settled");
  assert.equal(h.queue.length, 0);
  h.done();
});

test("a cancelled load while a board drag write is pending does not reload until it returns", async () => {
  const h = recoveryHarness();
  let pending = 1;
  h.recoverAbortedProjectsAll(h.client, h.schedule, () => pending);
  await h.step();
  await h.step();
  await h.step();
  assert.equal(h.counter.loads, 0, "no reload while the drag write is pending");
  pending = 0;
  await h.step();
  assert.equal(h.counter.loads, 1);
  h.done();
});

test("a board cache write inside the quiet window postpones the reload", async () => {
  const h = recoveryHarness();
  h.recoverAbortedProjectsAll(h.client, h.schedule, () => 0);
  await h.step();
  await new Promise((r) => setTimeout(r, 2));
  h.client.setQueryData(h.PROJECTS_ALL_QUERY_KEY, { load: 0, moved: true });
  await h.step();
  assert.equal(h.counter.loads, 0, "a fresh drag patch restarts the quiet window");
  await h.step();
  assert.equal(h.counter.loads, 1, "reload after a quiet window");
  h.done();
});

test("board drag writes are counted while in flight", async () => {
  let finish;
  const { default: moveTaskHandler, pendingBoardMoves } = load(
    "src/utils/api/global/apiHelpers/moveTaskHandler.ts",
    { "@/lib/httpClient": { putJson: () => new Promise((resolve) => { finish = resolve; }) }, "react-hot-toast": { __esModule: true, default: { error: () => {} } }, "@/lib/errors/userError": { notifyError() {} } },
  );
  assert.equal(pendingBoardMoves(), 0);
  const move = moveTaskHandler("Doing", 9, 77, "0", 5);
  assert.equal(pendingBoardMoves(), 1);
  finish({ status: 200 });
  assert.equal(await move, true);
  assert.equal(pendingBoardMoves(), 0);
});

const href = (task) => `/detail/project-${task.projectId}/${task.uniqueIndex}`;
const child = { id: 44, projectId: 6859, uniqueIndex: 45, title: "Child title", description_: { content: "Child body" } };

async function boardReturn(t) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project" });
  const names = ["window", "document", "Event", "MutationObserver", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = Object.fromEntries(names.map((n) => [n, global[n]]));
  Object.assign(global, { window: dom.window, document: dom.window.document, Event: dom.window.Event, MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true });
  window.scrollTo = () => {};
  Object.defineProperty(window.navigator, "connection", { value: { saveData: true } });
  dom.window.HTMLElement.prototype.getClientRects = function () { return this.closest("[hidden]") ? [] : [{}]; };
  const historyScript = fs.readFileSync(path.join(root, "src/app/layout.tsx"), "utf8").match(/id="ht-cached-task-history"\s+dangerouslySetInnerHTML=\{\{\s+__html: "([^"]+)"/)?.[1];
  assert.ok(historyScript);
  let settleTraversal = null;
  window.addEventListener("popstate", () => { if (settleTraversal) { const done = settleTraversal; settleTraversal = null; setImmediate(done); } }, true);
  loadSource(historyScript, {}, { globals: { window, CustomEvent: window.CustomEvent } });
  const cache = jiti(path.join(root, "src/lib/navigation/cachedTaskDetail.ts"));
  const client = new rq.QueryClient({ defaultOptions: { queries: { retry: false } } });
  let loads = 0, aborts = 0, boardMounts = 0;
  const Board = () => {
    const { data } = rq.useQuery({
      queryKey: ["projectsAll"], staleTime: 0, refetchOnMount: true,
      queryFn: ({ signal }) => {
        const n = ++loads;
        signal.addEventListener("abort", () => { aborts++; });
        return new Promise((resolve) => setTimeout(() => resolve({ load: n }), 30));
      },
    });
    React.useEffect(() => { boardMounts++; }, []);
    return React.createElement("section", { id: "kanban-page-container" }, `load ${data?.load ?? "none"}`);
  };
  const Detail = ({ initialTask }) => React.createElement("article", { "data-task-detail-path": href(initialTask) },
    React.createElement("h1", { id: "title-input" }, initialTask.title));
  const Navigation = load("src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx", {
    react: React, "react/jsx-runtime": require("react/jsx-runtime"), "react-dom": { flushSync },
    "next/navigation": { usePathname: () => window.location.pathname, useRouter: () => ({ replace: () => {}, refresh: () => {} }) },
    "@tanstack/react-query": rq,
    "@/lib/state": { useRecoilValue: () => ({ id: 2343 }) }, "@/store": { currentUserAtom: {} },
    "@/hooks/useFlag": { useFlag: (key) => key !== flags.HTPR_9939_INSTANT_TICKET_OPEN_FLAG },
    "@/lib/flags/keys": flags, "@/lib/navigation/cachedTaskDetail": cache,
    "@/hooks/Task Detail/useTicketShell": { loadTicketShell: async () => {}, useTicketHydrated: () => false, useTicketShell: () => undefined },
    "@/lib/analytics/productPerformance": { PRODUCT_PERFORMANCE_READY_EVENT: "hypertask:product-performance-ready" },
    "@/components/Modals/SwipeUnread/EmbeddedTaskDetail": { __esModule: true, default: Detail },
  }).default;
  const renderer = createRoot(document.getElementById("root"));
  let children = React.createElement(Board);
  const render = () => renderer.render(React.createElement(rq.QueryClientProvider, { client }, React.createElement(Navigation, { accountId: 2343 }, children)));
  t.after(async () => {
    await React.act(async () => renderer.unmount());
    client.clear(); dom.window.close();
    for (const n of names) global[n] = previous[n];
  });
  const wait = (ms) => React.act(() => new Promise((r) => setTimeout(r, ms)));
  window.history.replaceState({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ["board"] }, "", "/project");
  await React.act(async () => render());
  await wait(80);
  assert.equal(loads, 1);
  await React.act(async () => cache.openCachedTaskDetail({ queryClient: client, accountId: 2343, projectId: child.projectId, uniqueIndex: child.uniqueIndex, href: href(child), task: child }));
  await React.act(async () => { children = React.createElement(Detail, { initialTask: child }); render(); });
  assert.equal(document.getElementById("kanban-page-container"), null, "the board is unmounted while the ticket is open");
  const before = { loads, aborts, boardMounts };
  await React.act(() => new Promise((resolve) => { settleTraversal = resolve; window.history.back(); }));
  assert.equal(window.location.pathname, "/project");
  await React.act(async () => { children = React.createElement(Board); render(); });
  await wait(120);
  const board = document.getElementById("kanban-page-container");
  assert.ok(board && !board.closest("[hidden]"), "the board is visible");
  return { loads: loads - before.loads, aborts: aborts - before.aborts, mounts: boardMounts - before.boardMounts, text: board.textContent };
}

test("returning to the board loads it once and keeps the fresh response", async (t) => {
  const r = await boardReturn(t);
  assert.deepEqual({ loads: r.loads, aborts: r.aborts, mounts: r.mounts }, { loads: 1, aborts: 0, mounts: 1 });
  assert.equal(r.text, "load 2");
});
