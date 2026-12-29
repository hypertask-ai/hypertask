const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const React = require("react");
const { renderToPipeableStream } = require("react-dom/server");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const FOLDER = "src/components/PageComponents/TaskDetail/CommentAndDescription";
const nothing = () => null;
const childrenOnly = ({ children }) => children;
const nothingBy = (...names) => Object.fromEntries(names.map((name) => [name, { default: nothing }]));
const COMMENTS = Array.from({ length: 30 }, (_, index) => ({ id: String(index + 1), text: `Comment ${index + 1}. ${"A longer sentence about the work. ".repeat(30)}` }));

function threadPage(mobile) {
  const MobileViewContext = React.createContext(mobile);
  const Row = React.createContext(null);
  const items = COMMENTS.map((_, commentIndex) => ({ kind: "comment", commentIndex, id: `row-${commentIndex}` }));
  const task = {
    currentTask: { id: 42, projectId: 7049 }, newCommentIds: [], visibleFeedItems: items, agentRunActivities: [], uploadingComments: [],
    secondaryPanelsReady: true, descriptionStart: "server", liveRowsPendingFor: () => true, showLiveRows() {}, setCurrentId() {},
    virtualizer: { getTotalSize: () => 0, getVirtualItems: () => [], measureElement() {} },
    virtualizeIndexes: { taskInfoVirtualIndex: -1, descriptionVirtualIndex: 0, descriptionBottomVirtualIndex: 1, commentsStartVirtualIndex: 2, uploadingCommentsStartVirtualIndex: 32, numberOfComments: 30, numberOfUploadingComments: 0 },
  };
  const Thread = loadModule(`${FOLDER}/index.tsx`, {
    ...nothingBy("./DescriptionContainer/TopRow/DescriptionTopRow", "./UploadingDescription/UploadingDescriptionContainer", "./DescriptionContainer/DescriptionSubTasks/DescriptionSubTasks",
      "@/components/Common/AttachmentsView", "./UploadingComment/UploadingCommentContainer", "./DescriptionContainer/DescriptonBody",
      "../TaskInfoColumn/TaskInfo", "../PhoneTicket/PhoneTicketInfo", "@/components/Common/RichTextPersonHovercards", "./AgentRunActivityRow", "./CommentCreatedBy", "./CommentTaskActivity", "./CommentOptions/ReplyToComment", "./CommentReactions"),
    "next/dynamic": { default: () => nothing },
    "./DescriptionContainer/DescriptionSubTasks/DescriptionPages": { default: nothing, LinkedPageList: nothing },
    "./DescriptionContainer/BottomRow/DescriptionReactions": { default: () => React.createElement("button", null, "Add reaction") },
    "@/hooks/useFlag": { useFlag: () => true },
    "@/hooks/Task Detail/useThreadSettled": { useThreadSettled: () => ({ settled: false, slotRef() {} }) },
    "@/hooks/Task Detail/useTicketViewer": { useTicketViewer: () => ({ id: 7 }) },
    "@/hooks/MultiPages/useDoubleTap": { useDoubleTap: () => ({}) },
    "@/lib/contexts/mobileContext": { MobileViewContext },
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => task },
    "@/lib/contexts/TaskDetail/DescriptionProvider": { useDescriptionAndCommentsContext: () => ({ comments: COMMENTS, stacked: {}, description: "The ticket text" }) },
    "@/lib/contexts/CommentsContext": {
      CommentsProvider: ({ comment, i, children }) => React.createElement(Row.Provider, { value: { comment, i } }, children),
      useCommentsContext: () => React.useContext(Row),
    },
    "@/lib/state": { useRecoilState: () => [null, () => {}], useRecoilValue: () => null },
    "@/store": {},
    "@/models/enums": { CommandMode: {} },
    "@/lib/configs/taskDetail.config": { taskDetailSpacing: { mobile: { descriptionContainer: "" } } },
    "@/lib/constants/TaskDetail": {},
    "@/lib/taskDetailEditTarget": {},
    "@/lib/htc/isCommentCreatedByUser": { isCommentCreatedByUser: () => false },
    "@/utils/helperFunctions/linkifyHtml": { linkifyHtml: (html) => html },
    "@/styles/tiptap.module.scss": {},
    "lucide-react": { Reply: nothing },
    "./DescriptionContainer": { default: childrenOnly },
    "./DescriptionContainer/StaticDescriptionShell": { StaticDescriptionFrame: ({ html }) => React.createElement("article", null, html) },
    "./DescriptionContainer/DescriptionSubTasks/TaskPagesContext": { TaskPagesProvider: childrenOnly },
    "./BaseCommentAndDescriptionContainer": { default: ({ children }) => React.createElement("section", null, children) },
    "./TicketChatSessionsReminder": { TicketChatSessionsReminder: nothing },
    "./useFirstPaintThread": { useFirstPaintThread: () => ({ threadRows: items.map(({ id }, row) => ({ index: row + 2, key: id, start: 0 })) }) },
    "./CommentContainer/NewCommentComponent": { default: () => React.createElement("form", { id: "comment" }, "Write a comment. ".repeat(60)) },
    "./CommentBodyDesktop": { default: childrenOnly },
    "./CommentOptions": { CommentOptions: nothing },
    "./SwipeableCommentRow": { default: childrenOnly },
    "./CommentText": { default: () => React.createElement("p", { "data-comment-text": true }, React.useContext(Row).comment.text) },
  }).default;
  return React.createElement(Thread);
}

const serverHtml = (element) => new Promise((resolve, reject) => {
  const output = new PassThrough();
  let html = "";
  output.on("data", (chunk) => { html += chunk; });
  output.on("end", () => resolve(html));
  const { pipe } = renderToPipeableStream(element, { onShellReady: () => pipe(output), onError: reject });
});

for (const mobile of [false, true]) {
  test(`every comment is in place in the first picture of a long ticket (${mobile ? "phone" : "desktop"})`, async () => {
    const { document } = new JSDOM(await serverHtml(threadPage(mobile))).window;
    const inPlace = [...document.querySelectorAll("[data-index] [data-comment-text]")].map((text) => text.textContent);
    assert.deepEqual(inPlace, COMMENTS.map(({ text }) => text));
    for (const { id, text } of COMMENTS) assert.equal(document.querySelector(`[data-ticket-comment="${id}"] [data-comment-text]`)?.textContent, text, "a link can find its comment");
    assert.equal(document.querySelectorAll("[hidden] [data-comment-text]").length, 0);
    assert.equal(document.querySelector("[data-task-reactions-slot]")?.textContent, "Add reaction", "the reaction button waits for its own script");
    if (!mobile) {
      const box = document.querySelector("section form#comment");
      assert.ok(box, "the comment box waits outside the page");
      assert.equal(box.closest("[inert]"), null, "the comment box is hidden until the page has settled");
    }
  });
}

function browser(t) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/detail/project-7049/42" });
  const observer = class { observe() {} disconnect() {} };
  const globals = { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, MutationObserver: dom.window.MutationObserver, ResizeObserver: observer, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(global, name, { configurable: true, writable: true, value });
  dom.window.requestAnimationFrame = () => 1;
  dom.window.cancelAnimationFrame = () => {};
  const container = dom.window.document.getElementById("root");
  const reactRoot = createRoot(container);
  t.after(async () => {
    await React.act(async () => reactRoot.unmount());
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  });
  const show = (element) => React.act(async () => reactRoot.render(
    React.createElement(React.Suspense, { fallback: "Everything is gone" }, element)));
  const visibleText = () => [...container.childNodes].filter((node) => node.style?.display !== "none").map((node) => node.textContent).join("");
  return { show, visibleText };
}

function loadingEditor() {
  const stillLoading = new Promise(() => {});
  return { default: () => () => React.use(stillLoading) };
}

test("a comment keeps its text on screen while its editor loads", async (t) => {
  const { show, visibleText } = browser(t);
  const task = { editState: null, currentId: "comment-0" };
  const CommentText = loadModule(`${FOLDER}/CommentContainer/CommentText.tsx`, {
    ...nothingBy("./CollapsedCommentPreview"),
    "next/dynamic": loadingEditor(),
    "@/hooks/Task Detail/CommentAndDescriptionHooks/useSaveContent": { default: () => ({}) },
    "@/lib/contexts/CommentsContext": { useCommentsContext: () => ({ comment: COMMENTS[0], isStacked: false, i: 0 }) },
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => task },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/lib/state": { useRecoilState: () => [{ id: 7 }] },
    "@/store": {},
    "@/styles/tiptap.module.scss": {},
    "./InnerHTMLComment": { default: ({ commentText }) => React.createElement("p", null, commentText) },
  }).default;
  await show(React.createElement(CommentText, { key: "comment" }));
  assert.equal(visibleText(), COMMENTS[0].text);
  task.editState = 0;
  await show(React.createElement(CommentText, { key: "comment" }));
  assert.equal(visibleText(), COMMENTS[0].text);
});

function commentField(task, route = { pathname: "/detail/project-7049/42", dock: false }, thumbButtons = false, aiChatOpen = false) {
  return loadModule(`${FOLDER}/CommentContainer/NewCommentComponent.tsx`, {
    ...nothingBy("@/components/Global/MobileCreateTaskButton", "../../TaskOptions/RemindMeTaskDetail"),
    "../../PhoneTicket/PhoneTicketActions": { __esModule: true, default: nothing, PhoneTicketInboxActions: nothing },
    "next/dynamic": loadingEditor(),
    "@/models/model": {},
    "@/lib/state": { useRecoilState: (atom) => React.useState(atom === "ai-chat" && aiChatOpen) },
    "@/store": { showAIChatInterfaceAtom: "ai-chat" },
    "@/hooks/Task Detail/CommentAndDescriptionHooks/useSaveContent": { default: () => ({}) },
    "@/hooks/Task Detail/useArchiveAndNavigate": { default: () => ({}) },
    "@/hooks/useFlag": { useFlag: (flag) => flag !== "htpr-10923-thumb-buttons" || thumbButtons },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(true) },
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => task },
    "@/lib/contexts/TaskDetail/DescriptionProvider": { useDescriptionAndCommentsContext: () => ({}) },
    "lucide-react": { Check: nothing },
    "@/lib/IconsLocal": { ArchiveNotificationIcon: nothing },
    "@/lib/snippets": { getTiptapEditorForMode: () => null, subscribeTiptapEditorReady: () => () => {}, OPEN_COMMENT_SNIPPET_EVENT: "open-snippet" },
    "@/lib/mobileCommentViewport": loadModule("src/lib/mobileCommentViewport.ts"),
    "@/components/Global/mobileShellVisibility": { shouldShowMobileDock: () => route.dock },
    "next/navigation": { usePathname: () => route.pathname },
    "@/components/RTE/draftSync": { getTaskDraftContent: () => "" },
    "@/components/RTE/Components/AudioButton": { AudioButton: nothing },
  }).default;
}

const phoneTask = (inboxItems = 0) => ({ parsedTask: JSON.stringify({ id: 42 }), currentTask: { id: 42, _count: { notifications: inboxItems } }, currentId: "", draftsFromTQ: [], setCurrentId() {}, forceOpenEdit() {}, setLoading() {} });

test("the phone leaves room for the inbox buttons above the comment field from the first picture", async (t) => {
  const { show } = browser(t);
  const roomFor = async (inboxItems) => {
    await show(React.createElement(commentField(phoneTask(inboxItems)), { key: inboxItems }));
    return Number.parseFloat(document.querySelector('#bottom + [aria-hidden="true"]').style.height);
  };
  const plain = await roomFor(0);
  assert.equal(document.body.textContent.includes("Remove notification"), false);
  const withButtons = await roomFor(1);
  assert.equal(document.body.textContent.includes("Remove notification"), true);
  assert.deepEqual([plain, withButtons], [74, 106]);
});

test("Ask AI and New task take no extra room; only an inbox item adds a row", async (t) => {
  const { show } = browser(t);
  const roomFor = async (inboxItems) => {
    await show(React.createElement(commentField(phoneTask(inboxItems), undefined, true), { key: inboxItems }));
    return document.querySelector('#bottom + [aria-hidden="true"]').style.height;
  };
  assert.deepEqual([await roomFor(0), await roomFor(1)], ["74px", "126px"]);
});

test("the phone comment field moves behind the AI chat while the chat is open", async (t) => {
  const { show } = browser(t);
  const layer = async (aiChatOpen) => {
    await show(React.createElement(commentField(phoneTask(), undefined, false, aiChatOpen), { key: String(aiChatOpen) }));
    return document.querySelector("#comment").style.zIndex;
  };
  assert.deepEqual([await layer(false), await layer(true)], ["101", "var(--z-popup)"]);
});

test("the phone comment field of a ticket opened from the inbox sits at the bottom from the first picture", async (t) => {
  const { show } = browser(t);
  window.requestAnimationFrame = (draw) => { draw(); return 1; };
  document.documentElement.style.setProperty("--mobile-dock-h", "65px");
  const distanceFromBottom = async (opened) => {
    const field = commentField({ ...phoneTask(), ...opened }, { pathname: "/inbox", dock: true });
    await show(React.createElement(field, { key: JSON.stringify(opened) }));
    return [...document.querySelectorAll("[style]")].map((element) => element.style.bottom).find(Boolean);
  };
  assert.equal(await distanceFromBottom({}), "65px");
  assert.equal(await distanceFromBottom({ cachedEditorAfterPaint: true }), "0px");
});

test("the phone keeps its comment field on screen while the editor loads", async (t) => {
  const { show, visibleText } = browser(t);
  const task = phoneTask();
  const NewComment = commentField(task);
  await show(React.createElement(NewComment, { key: "field" }));
  assert.match(visibleText(), /Add a comment…/);
  assert.match(document.body.style.getPropertyValue("--ticket-composer-h"), /^\d+px$/, "the buttons above the field know its height");
  task.currentId = "comment-input";
  await show(React.createElement(NewComment, { key: "field" }));
  assert.match(visibleText(), /Add a comment…/);
});
