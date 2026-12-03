const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { hydrateRoot } = require("react-dom/client");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const FLAG = "htpr-9890-task-detail-layout-stability";
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

function load(relativePath, mocks) {
  const compiled = ts.transpileModule(read(relativePath), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", compiled)((name) => {
    if (name in mocks) return { __esModule: true, ...mocks[name] };
    assert.ok(["react", "react/jsx-runtime", "@tanstack/react-query"].includes(name), `Unexpected dependency: ${name}`);
    return require(name);
  }, exports);
  return exports;
}

function withBrowserGlobals(t) {
  const previous = new Map(["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  });
  delete global.window;
  delete global.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
}

test("flag is an EVERYONE bugfix with a small release risk", () => {
  const source = read(`src/lib/flags/definitions/${FLAG}.ts`);
  assert.match(source, new RegExp(`"${FLAG}"`));
  assert.match(source, /kind: "bugfix"/);
  assert.match(source, /defaultMode: "EVERYONE"/);
  assert.match(source, /shippedOn: "2026-12-03"/);
  assert.match(source, /risk: "small"/);
});

test("the ticket page load carries its tags in the same shape as the metadata read", () => {
  const include = read("src/utils/controllers/taskDetail/load.ts").match(/export function taskDetailInclude[\s\S]*?satisfies Prisma\.TaskInclude/)?.[0];
  assert.ok(include);
  assert.match(include, /\n    taskLabels: \{ include: \{ label: true \} \},/);
  assert.match(read("src/lib/api/task-writes/detail-meta-read.ts"), /prisma\.taskLabel\.findMany\(\{\s*where: \{ taskId: id \},\s*include: \{ label: true \},/);
});

test("ticket detail seeds tags from the loaded ticket only with the flag on", () => {
  const source = read("src/app/detail/[...slug]/useTaskDetailState.tsx");
  assert.match(source, /const labelsOnLoad = useFlag\(HTPR_9890_TASK_DETAIL_LAYOUT_STABILITY_FLAG\);/);
  assert.match(source, /useGetAllTaskLabels\(\s*_parsedTask\.id,\s*labelsOnLoad \? _parsedTask\?\.taskLabels : \[\]\s*\)/);
  assert.match(read("src/app/share/SharedTaskDetailComp.tsx"), /useGetAllTaskLabels\(parsedTask\?\.id, \[\]\)/);
});

const serverTags = [{ id: 1, taskId: 42, labelId: 7, label: { id: 7, value: "Bug" } }];
const freshTags = [{ id: 2, taskId: 42, labelId: 8, label: { id: 8, value: "P1" } }];

function metaField(metaTags = freshTags) {
  return load("src/lib/useTaskDetailMetaField.ts", {
    "@/hooks/General/useAuth": { useAuth: () => ({ authenticatedUserId: 985 }) },
    "@/hooks/General/useHydrated": load("src/hooks/General/useHydrated.ts", {}),
    "@/lib/taskDetailReads": {
      fetchTaskDetailMeta: async () => ({ labels: metaTags }),
      shouldRefetchDetailOnMount: () => false,
    },
  }).useTaskDetailMetaField;
}

function tagsHtml(initialData) {
  const useTaskDetailMetaField = metaField();
  function Tags() {
    const { data } = useTaskDetailMetaField("labels", ["taskLabels", 42], 42, async () => [], initialData);
    return React.createElement("ul", null, (data ?? []).map((tag) => React.createElement("li", { key: tag.id }, tag.label.value)));
  }
  return renderToString(React.createElement(QueryClientProvider, { client: new QueryClient() }, React.createElement(Tags)));
}

test("server tags paint in the first HTML instead of popping in after the metadata read", (t) => {
  withBrowserGlobals(t);
  assert.equal(tagsHtml(serverTags), "<ul><li>Bug</li></ul>");
  assert.equal(tagsHtml([]), "<ul></ul>", "an empty list from other callers still waits for the metadata read");
  assert.equal(tagsHtml(undefined), "<ul></ul>");
});

test("seeded tags hydrate without a mismatch and later writes still replace them", async (t) => {
  withBrowserGlobals(t);
  const useTaskDetailMetaField = metaField(serverTags);
  function Tags() {
    const { data } = useTaskDetailMetaField("labels", ["taskLabels", 42], 42, async () => [], serverTags);
    return React.createElement("ul", null, (data ?? []).map((tag) => React.createElement("li", { key: tag.id }, tag.label.value)));
  }
  const serverHtml = renderToString(React.createElement(QueryClientProvider, { client: new QueryClient() }, React.createElement(Tags)));
  const dom = new JSDOM(`<div id="root">${serverHtml}</div>`, { url: "https://app.hypertask.ai/detail/project-15/9890" });
  t.after(() => dom.window.close());
  global.window = dom.window;
  global.document = dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const errors = [];
  let reactRoot;
  await React.act(async () => {
    reactRoot = hydrateRoot(document.getElementById("root"), React.createElement(QueryClientProvider, { client }, React.createElement(Tags)), {
      onRecoverableError: (error) => errors.push(error.message),
    });
  });
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.deepEqual(errors, []);
  assert.equal(document.getElementById("root").textContent, "Bug", "the tags painted by the server stay on screen through hydration");
  await React.act(async () => client.setQueryData(["taskLabels", 42], freshTags));
  assert.equal(document.getElementById("root").textContent, "P1");
  await React.act(async () => reactRoot.unmount());
});

const MobileViewContext = React.createContext(false);
const TaskContext = React.createContext(null);
const noop = () => null;
const childrenOnly = ({ children }) => children;
let steadyInfoCard = false;

const Thread = load("src/components/PageComponents/TaskDetail/CommentAndDescription/index.tsx", {
  "@/hooks/useFlag": { useFlag: (key) => key === FLAG && steadyInfoCard },
  "@/hooks/General/useHydrated": load("src/hooks/General/useHydrated.ts", {}),
  "@/hooks/Task Detail/useThreadSettled": { useThreadSettled: () => ({ settled: true, slotRef: () => {} }) },
  "./SettledComposerSlot": { SettledComposerSlot: childrenOnly },
  "@/components/PageComponents/TaskDetail/CommentAndDescription/SettledComposerSlot": { SettledComposerSlot: childrenOnly },
  "@/lib/flags/keys": { HTPR_6899_STABLE_LAYOUT_FLAG: "stable", HTPR_9890_TASK_DETAIL_LAYOUT_STABILITY_FLAG: FLAG },
  "@/lib/flags/definitions/htpr-7318-ticket-chat-reminder": { HTPR_7318_TICKET_CHAT_REMINDER_FLAG: "htpr-7318-ticket-chat-reminder" },
  "@/lib/flags/definitions/htpr-9830-tabular-chrome-stability": { HTPR_9830_TABULAR_CHROME_STABILITY_FLAG: "htpr-9830-tabular-chrome-stability" },
  "@/lib/contexts/mobileContext": { MobileViewContext },
  "next/dynamic": { default: () => noop },
  "./DescriptionContainer": { default: childrenOnly },
  "./DescriptionContainer/TopRow/DescriptionTopRow": { default: noop },
  "@/lib/contexts/TaskDetail/DescriptionProvider": { useDescriptionAndCommentsContext: () => ({ comments: [], stacked: {}, description: "Ticket body" }) },
  "./DescriptionContainer/StaticDescriptionShell": { StaticDescriptionFrame: ({ html }) => React.createElement("article", null, html) },
  "@/utils/helperFunctions/linkifyHtml": { linkifyHtml: (html) => html },
  "./UploadingDescription/UploadingDescriptionContainer": { default: noop },
  "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => React.useContext(TaskContext) },
  "./DescriptionContainer/DescriptionSubTasks/DescriptionSubTasks": { default: noop },
  "./DescriptionContainer/DescriptionSubTasks/DescriptionPages": { default: noop },
  "./DescriptionContainer/DescriptionSubTasks/TaskPagesContext": { TaskPagesProvider: childrenOnly },
  "@/lib/contexts/CommentsContext": { CommentsProvider: childrenOnly },
  "./CommentContainer/CommentsContainer": { default: noop },
  "./UploadingComment/UploadingCommentContainer": { default: noop },
  "./CommentContainer/NewCommentComponent": { default: noop },
  "./DescriptionContainer/DescriptonBody": { default: () => React.createElement("article", null, "Ticket body") },
  "../TaskInfoColumn/TaskInfo": { default: () => React.createElement("aside", { "data-task-info": true }, "Info card") },
  "@/lib/configs/taskDetail.config": { taskDetailSpacing: { mobile: { descriptionContainer: "" } } },
  "./BaseCommentAndDescriptionContainer": { default: ({ children }) => React.createElement("section", null, children) },
  "@/components/Common/RichTextPersonHovercards": { default: noop },
  "./AgentRunActivityRow": { default: noop },
  "./TicketChatSessionsReminder": { TicketChatSessionsReminder: noop },
}).default;

function TaskState({ children }) {
  const [pending, setPending] = React.useState(true);
  const value = {
    currentTask: { id: 42, projectId: 7049 },
    secondaryPanelsReady: false,
    cachedLayout: false,
    descriptionStart: "server",
    virtualizer: {
      getTotalSize: () => 1200,
      getVirtualItems: () => [{ index: 1, key: "description", start: 500 }, { index: 2, key: "description-bottom", start: 1000 }],
      measureElement: () => {},
    },
    virtualizeIndexes: { taskInfoVirtualIndex: 0, descriptionVirtualIndex: 1, descriptionBottomVirtualIndex: 2, commentsStartVirtualIndex: 3, numberOfComments: 0, numberOfUploadingComments: 0 },
    visibleFeedItems: [],
    liveRowsPendingFor: (descriptionFirst) => descriptionFirst && pending,
    showLiveRows: () => React.startTransition(() => setPending(false)),
  };
  return React.createElement(TaskContext.Provider, { value }, children);
}

const phonePage = () => React.createElement(MobileViewContext.Provider, { value: true },
  React.createElement(TaskState, null, React.createElement(Thread, {})));

async function hydratePhone(t, flagOn) {
  steadyInfoCard = flagOn;
  t.after(() => { steadyInfoCard = false; });
  withBrowserGlobals(t);
  const serverHtml = renderToString(phonePage());
  const dom = new JSDOM(`<div id="root">${serverHtml}</div>`, { url: "https://app.hypertask.ai/detail/project-7049/6515" });
  t.after(() => dom.window.close());
  const container = dom.window.document.getElementById("root");
  const serverCard = container.querySelector("[data-task-info]");
  global.window = dom.window;
  global.document = dom.window.document;
  const errors = [];
  let reactRoot;
  await React.act(async () => {
    reactRoot = hydrateRoot(container, phonePage(), { onRecoverableError: (error) => errors.push(error.message) });
  });
  const result = { errors, serverCard, liveCard: container.querySelector("[data-task-info]") };
  await React.act(async () => reactRoot.unmount());
  return result;
}

test("phone info card stays mounted through hydration while secondary panels are still waking up", async (t) => {
  const { errors, serverCard, liveCard } = await hydratePhone(t, true);
  assert.deepEqual(errors, []);
  assert.ok(serverCard, "the info card is in the server HTML");
  assert.equal(liveCard, serverCard, "hydration keeps the same info card node instead of dropping and re-adding it");
});

test("flag off keeps the previous phone timing, where the card waits for secondary panels", async (t) => {
  const { serverCard, liveCard } = await hydratePhone(t, false);
  assert.equal(serverCard, null);
  assert.equal(liveCard, null);
});
