const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { hydrateRoot } = require("react-dom/client");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const flushQueryNotifications = () => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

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

test("the ticket page load carries its tags in the same shape as the metadata read", () => {
  const include = read("src/utils/controllers/taskDetail/load.ts").match(/export function taskDetailInclude[\s\S]*?satisfies Prisma\.TaskInclude/)?.[0];
  assert.ok(include);
  assert.match(include, /\n    taskLabels: \{ include: \{ label: true \}, orderBy: \{ id: "asc" \} \},/);
  assert.match(read("src/lib/api/task-writes/detail-meta-read.ts"), /taskLabels: \{ include: \{ label: true \}, orderBy: \{ id: "asc" \} \},/);
});

test("ticket detail seeds tags from the loaded ticket", () => {
  const source = read("src/app/detail/[...slug]/useTaskDetailState.tsx");
  assert.match(source, /useGetAllTaskLabels\(\s*_parsedTask\.id,\s*_parsedTask\?\.taskLabels\s*\)/);
  assert.match(read("src/app/share/SharedTaskDetailComp.tsx"), /useGetAllTaskLabels\(parsedTask\?\.id, \[\]\)/);
});

const serverTags = [{ id: 1, taskId: 42, labelId: 7, label: { id: 7, value: "Bug" } }];
const freshTags = [{ id: 2, taskId: 42, labelId: 8, label: { id: 8, value: "P1" } }];

function metaField(metaTags = freshTags) {
  return loadModule("src/lib/useTaskDetailMetaField.ts", {
    "@/hooks/General/useAuth": { useAuth: () => ({ authenticatedUserId: 985 }) },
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
  await flushQueryNotifications();
  assert.deepEqual(errors, []);
  assert.equal(document.getElementById("root").textContent, "Bug", "the tags painted by the server stay on screen through hydration");
  client.setQueryData(["taskLabels", 42], freshTags);
  await flushQueryNotifications();
  assert.equal(document.getElementById("root").textContent, "P1");
  await React.act(async () => reactRoot.unmount());
});

const MobileViewContext = React.createContext(false);
const TaskContext = React.createContext(null);
const noop = () => null;
const childrenOnly = ({ children }) => children;
const linkedPages = () => React.createElement("nav", null, "Pages (1)");

const Thread = loadModule("src/components/PageComponents/TaskDetail/CommentAndDescription/index.tsx", {
  "@/hooks/useFlag": { useFlag: (key) => key === "htpr-10738-steady-ticket-rows" },
  "@/hooks/Task Detail/useThreadSettled": { useThreadSettled: () => ({ settled: true, slotRef: () => {} }) },
  "./SettledComposerSlot": { SettledComposerSlot: childrenOnly },
  "@/components/PageComponents/TaskDetail/CommentAndDescription/SettledComposerSlot": { SettledComposerSlot: childrenOnly },
  "@/lib/flags/keys": { HTPR_6899_STABLE_LAYOUT_FLAG: "stable" },
  "@/lib/contexts/mobileContext": { MobileViewContext },
  "next/dynamic": { default: () => noop },
  "./DescriptionContainer": { default: childrenOnly },
  "./DescriptionContainer/TopRow/DescriptionTopRow": { default: noop },
  "./DescriptionContainer/BottomRow/DescriptionReactions": { default: noop },
  "@/lib/contexts/TaskDetail/DescriptionProvider": { useDescriptionAndCommentsContext: () => ({ comments: [{ id: "77", text: "Newest" }], stacked: {}, description: "Ticket body" }) },
  "./DescriptionContainer/StaticDescriptionShell": { StaticDescriptionFrame: ({ html }) => React.createElement("article", null, html) },
  "@/utils/helperFunctions/linkifyHtml": { linkifyHtml: (html) => html },
  "./UploadingDescription/UploadingDescriptionContainer": { default: noop },
  "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => React.useContext(TaskContext) },
  "./DescriptionContainer/DescriptionSubTasks/DescriptionSubTasks": { default: () => React.createElement("nav", { "data-sub-tasks": true }, "Add sub-tasks") },
  "@/components/Common/AttachmentsView": { default: () => React.createElement("figure", null, "Attachment") },
  "./DescriptionContainer/DescriptionSubTasks/DescriptionPages": { default: linkedPages, LinkedPageList: linkedPages },
  "./DescriptionContainer/DescriptionSubTasks/TaskPagesContext": { TaskPagesProvider: childrenOnly },
  "@/lib/contexts/CommentsContext": { CommentsProvider: childrenOnly },
  "./CommentContainer/CommentsContainer": { default: () => React.createElement("p", { "data-comment": true }, "Newest") },
  "next/navigation": { useSearchParams: () => new URLSearchParams() },
  "./UploadingComment/UploadingCommentContainer": { default: noop },
  "./CommentContainer/NewCommentComponent": { default: noop },
  "./DescriptionContainer/DescriptonBody": { default: () => React.createElement(React.Fragment, null, React.createElement("article", null, "Ticket body"), React.createElement("figure", null, "Attachment")) },
  "../TaskInfoColumn/TaskInfo": {},
  "../PhoneTicket/PhoneTicketInfo": { default: () => React.createElement("aside", { "data-task-info": true }, "Info card") },
  "@/lib/configs/taskDetail.config": { __esModule: true, taskDetailSpacing: { mobile: { descriptionContainer: "" } }, default: { searchParams: { commentId: "commentId", reply: "reply", audio: "audio", inboxFlow: "inboxFlow" } } },
  "./BaseCommentAndDescriptionContainer": { default: ({ children }) => React.createElement("section", null, children) },
  "@/components/Common/RichTextPersonHovercards": { default: noop },
  "./AgentRunActivityRow": { default: noop },
  "./TicketChatSessionsReminder": { TicketChatSessionsReminder: noop },
}).default;

function TaskState({ children, openedInApp = false }) {
  const [pending, setPending] = React.useState(!openedInApp);
  const value = {
    currentTask: { id: 42, projectId: 7049 },
    secondaryPanelsReady: false,
    cachedLayout: false,
    descriptionStart: "server",
    virtualizer: {
      getTotalSize: () => 1200,
      getVirtualItems: () => [{ index: 1, key: "description", start: 500 }, { index: 2, key: "description-bottom", start: 1000 }, { index: 3, key: "comment:77", start: 1000 }],
      measureElement: () => {},
    },
    virtualizeIndexes: { taskInfoVirtualIndex: 0, descriptionVirtualIndex: 1, descriptionBottomVirtualIndex: 2, commentsStartVirtualIndex: 3, numberOfComments: 1, numberOfUploadingComments: 0, uploadingCommentsStartVirtualIndex: 4, totalCount: 4 },
    comments: [{ id: "77" }],
    newCommentIds: [],
    newCommentsLastReadAt: "2026-12-01T00:00:00.000Z",
    scrollSetting: "Bottom",
    visibleFeedItems: [{ kind: "comment", commentIndex: 0, id: "comment:77" }],
    liveRowsPendingFor: (descriptionFirst) => descriptionFirst && pending,
    showLiveRows: () => React.startTransition(() => setPending(false)),
  };
  return React.createElement(TaskContext.Provider, { value }, children);
}

const phonePage = () => React.createElement(MobileViewContext.Provider, { value: true },
  React.createElement(TaskState, null, React.createElement(Thread, {})));

const threadStyle = (container) => container.querySelector("[data-steady-reactions]").style;
const descriptionRows = (container) => [...container.querySelectorAll('[data-index="1"] :is(article, figure, nav, [data-task-reactions-slot])')]
  .map((row) => row.localName === "div" ? "reactions" : row.textContent);

async function hydratePhone(t) {
  withBrowserGlobals(t);
  const serverHtml = renderToString(phonePage());
  const dom = new JSDOM(`<div id="root">${serverHtml}</div>`, { url: "https://app.hypertask.ai/detail/project-7049/6515" });
  t.after(() => dom.window.close());
  const container = dom.window.document.getElementById("root");
  const serverCard = container.querySelector("[data-task-info]");
  const serverRows = descriptionRows(container);
  const serverHeight = threadStyle(container).height;
  const serverComments = [...container.querySelectorAll("[data-comment]")];
  const serverStart = container.querySelector("[data-steady-reactions]").dataset.ticketStart;
  global.window = dom.window;
  global.document = dom.window.document;
  const errors = [];
  let reactRoot;
  await React.act(async () => {
    reactRoot = hydrateRoot(container, phonePage(), { onRecoverableError: (error) => errors.push(error.message) });
  });
  const result = {
    errors, serverCard, serverRows, serverHeight,
    liveCard: container.querySelector("[data-task-info]"),
    liveRows: descriptionRows(container),
    liveHeight: threadStyle(container).height,
    serverComments, serverStart,
    keptComment: container.querySelector("[data-comment]") === serverComments[0],
  };
  await React.act(async () => reactRoot.unmount());
  return result;
}

test("phone info card stays mounted through hydration while secondary panels are still waking up", async (t) => {
  const { errors, serverCard, liveCard } = await hydratePhone(t);
  assert.deepEqual(errors, []);
  assert.ok(serverCard, "the info card is in the server HTML");
  assert.equal(liveCard, serverCard, "hydration keeps the same info card node instead of dropping and re-adding it");
});

test("the first drawing already holds every description row the live ticket ends with", async (t) => {
  const { serverRows, liveRows } = await hydratePhone(t);
  assert.deepEqual(liveRows, ["Ticket body", "Attachment", "reactions", "Add sub-tasks", "Pages (1)"]);
  assert.deepEqual(serverRows, liveRows, "a row that only arrives after hydration pushes everything below it down");
});

test("the first drawing takes its real height instead of the estimate for unmeasured rows", async (t) => {
  const { serverHeight, liveHeight } = await hydratePhone(t);
  assert.equal(serverHeight, "");
  assert.equal(liveHeight, "1200px");
});

test("the first drawing holds the comments and says where the ticket starts, so the page never has to scroll later", async (t) => {
  const { errors, serverComments, serverStart, keptComment } = await hydratePhone(t);
  assert.deepEqual(errors, []);
  assert.equal(serverComments.length, 1, "a comment that only arrives after hydration leaves no place to start at");
  assert.equal(serverStart, "bottom");
  assert.ok(keptComment, "hydration keeps the comment the server drew");
});

test("a ticket opened from inside the app carries no start marker, so it still scrolls to its place", (t) => {
  withBrowserGlobals(t);
  const html = renderToString(React.createElement(MobileViewContext.Provider, { value: true },
    React.createElement(TaskState, { openedInApp: true }, React.createElement(Thread, {}))));
  assert.match(html, /data-steady-reactions/);
  assert.doesNotMatch(html, /data-ticket-start/);
});
