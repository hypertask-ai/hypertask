const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const ts = require("typescript");
require("tsx/cjs");

const root = path.resolve(__dirname, "..");
function load(relativePath, stubs = {}) {
  const filename = path.join(root, relativePath);
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", compiled)(
    (specifier) => stubs[specifier] ?? createRequire(filename)(specifier), loaded, loaded.exports,
  );
  return loaded.exports;
}

const builtin = load("src/lib/constants/builtinViews.ts");

test("archived and trashed blockers stay out of Blocked rows and counts without clearing their markers", () => {
  const tasks = ["Normal", "Archive", "Deleted"].map((status, index) => ({
    id: index + 1, projectId: 15, sectionId: 10, section: "Doing", status,
    waitingOnUserId: 985, blockerCommentId: 99, blockingTasks: [{ id: 9 }],
  }));
  const project = { tasks, section: [{ id: 10, section_title: "Doing" }] };
  for (const leaveFinishedOut of [false, true]) {
    const context = { currentUserId: 985, leaveFinishedOut };
    assert.deepEqual(tasks.filter(task => builtin.blockedPredicate(task, context)).map(task => task.id), [1]);
    assert.deepEqual(tasks.filter(task => builtin.blockedByMePredicate(task, context)).map(task => task.id), [1]);
    assert.deepEqual(builtin.getBlockedByMeSections(project, context).flatMap(section => section.items.map(task => task.id)), [1]);
  }
  const { openBlockingTasks } = load("src/lib/blockingTasks.ts");
  assert.deepEqual(openBlockingTasks(tasks.map(targetTask => ({ targetTask })), new Map()).map(task => task.id), [1]);
  assert.ok(tasks.every(task => task.waitingOnUserId === 985 && task.blockerCommentId === 99));
});

test("active blocker queries exclude archived and trashed related tickets before returning rows", () => {
  const { blockedByRelationsInclude } = load("src/utils/controllers/projects/getAllIncludes.ts");
  const query = blockedByRelationsInclude(985);
  const rows = ["Normal", "Archive", "Deleted"].map(status => ({ status, project: { ownerId: 985 } }));
  const selected = rows.filter(row => query.where.targetTask.status === undefined || row.status === query.where.targetTask.status);
  assert.deepEqual(selected.map(row => row.status), ["Normal"]);
  assert.ok(query.where.targetTask.project.is, "board access remains part of the query");
});

test("archiving a blocker survives a warm board refresh, a fresh reload, and explicit restore", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "https://app.hypertask.ai/project?id=6646" });
  const previous = { window: global.window, document: global.document, IS_REACT_ACT_ENVIRONMENT: global.IS_REACT_ACT_ENVIRONMENT };
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const user = { id: 985 };
  const task = { id: 6646, projectId: 6646, sectionId: 10, uniqueIndex: 1, section: "Doing", parentTask: null, title: "Archive blocker", status: "Normal", ranking: "a", subTasks: [], assignees: [], waitingOnUserId: 985, blockerCommentId: 99 };
  const project = { id: task.projectId, title: "Blocker board", section: [{ id: 10, section_title: "Doing", visibility: true }] };
  const requests = [];
  const { load: loadController } = require("./task-route-loader.cjs");
  const includes = load("src/utils/controllers/projects/getAllIncludes.ts");
  const boardRead = loadController("src/utils/controllers/projects/getBoardTasks.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: async () => structuredClone(project) },
      task: { findMany: async ({ where }) => [task].filter(row => row.projectId === where.projectId && row.status === where.status).map(row => ({ ...structuredClone(row), relatedFromTasks: [] })) },
    } },
    "./getAllIncludes": includes,
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: value => value },
    "@/utils/controllers/tasks/attachWaitingOnUsers": { attachWaitingOnUsers: async rows => rows },
  }).default;
  const api = {
    post: async (url, body) => {
      requests.push([url, body]);
      if (url === "/api/tasks/(un)archive") {
        task.status = body.status;
        return { data: structuredClone(task) };
      }
      if (url === "/api/projects/boardTasks") {
        const response = await boardRead(project.id, user.id, user.id);
        assert.equal(response.status, 200);
        return { data: response.json };
      }
      if (url === "/api/projects/getAll") return { data: [structuredClone(project)] };
      throw new Error(`Unexpected request: ${url}`);
    },
  };
  const homepage = load("src/utils/api/Homepage/index.ts", { axios: api });
  const archiveTask = load("src/utils/api/global/apiHelpers/archiveTask.ts", { axios: api }).default;
  const typedClient = load("src/lib/api/typedClient.ts", { axios: api });
  const boards = load("src/hooks/Homepage/useGetBoards.ts", { "@/utils/api/Homepage": homepage, "@/lib/api/typedClient": typedClient });
  const reconcile = load("src/lib/boardSync/reconcileActiveBoardQuery.ts", { "@/utils/api/Homepage": homepage });
  const store = require("../src/store");
  const UpdateKanban = load("src/hooks/MultiPages/useUpdateTaskInBoards.tsx", {
    "@/utils/api/global": { archiveTask },
    "@/lib/state": {
      useRecoilState: atom => [atom === store.currentProjectAtom ? project : user, () => {}],
      useRecoilValue: () => ({}), useSetRecoilState: () => () => {},
    },
    "next/navigation": { useRouter: () => ({ replace() {}, refresh() {} }) },
    "react-hot-toast": Object.assign(() => {}, { dismiss() {} }),
    "../General/useUndo": { useUndoContext: () => ({ performActionAndStoreUndoData() {}, undoAction() {} }) },
    "../Inbox/useGlobalFocusHandler": () => ({ archiveNotificationGetter() {} }),
    "@/lib/boardSync/reconcileActiveBoardQuery": reconcile,
  }).default;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let boardQuery, archive;
  const Board = () => {
    boardQuery = boards.useGetAllBoards(user, String(project.id));
    archive = UpdateKanban().removeFromListWithStatus;
    return React.createElement("div", { id: "cards" }, boardQuery.data?.updatedProjects[0]?.sections[0]?.items.map(item => React.createElement("span", { key: item.id }, item.title)));
  };
  const reactRoot = createRoot(document.getElementById("root"));
  const render = () => reactRoot.render(React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(Board)));
  const cardIds = () => queryClient.getQueryData(["projectsAll"]).updatedProjects[0].tasks.map(item => item.id);
  try {
    await React.act(async () => { render(); });
    await React.act(async () => { await boardQuery.refetch(); });
    assert.deepEqual(cardIds(), [task.id]);
    assert.deepEqual(queryClient.getQueryData(homepage.BOARD_TASKS_KEY(project.id, user.id)).tasks.map(item => item.id), [task.id]);
    await React.act(async () => { await archive(task.sectionId, task.projectId, task.id, "Archive"); });
    assert.equal(task.status, "Archive");
    assert.deepEqual(cardIds(), []);
    await React.act(async () => { await boardQuery.refetch(); });
    assert.deepEqual(cardIds(), [], "refresh must not rehydrate the blocker from the five-minute board cache");
    assert.equal(document.getElementById("cards").textContent, "");
    await React.act(async () => {
      queryClient.removeQueries({ queryKey: ["boardTasks"] });
      await boardQuery.refetch();
    });
    assert.deepEqual(cardIds(), [], "a cold board read still excludes the archived blocker");
    assert.equal(task.waitingOnUserId, user.id);
    assert.equal(task.blockerCommentId, 99);
    await React.act(async () => { await archive(task.sectionId, task.projectId, task.id, "Normal"); });
    await React.act(async () => { await boardQuery.refetch(); });
    assert.deepEqual(cardIds(), [task.id], "only an explicit restore brings the blocker back");
    assert.deepEqual(requests.filter(([url]) => url === "/api/tasks/(un)archive").map(([, body]) => body.status), ["Archive", "Normal"]);
  } finally {
    await React.act(async () => reactRoot.unmount());
    queryClient.clear();
    dom.window.close();
    Object.assign(global, previous);
  }
});
