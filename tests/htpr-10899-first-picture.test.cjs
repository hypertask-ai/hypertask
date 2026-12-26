const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");
const { drawFirstPicture } = require("./helpers/firstPicture.cjs");

const VIEWER = 7;
const task = { id: 42, projectId: 7049, uniqueIndex: 31, ticketNumber: "qasa-31", title: "Card title", section: "Doing", description_: { content: "<p>Body</p>" }, assignees: [], taskLabels: [] };
const comment = (id, hour, text) => ({ id: String(id), text: `<p>${text}</p>`, createdAt: `2026-12-01T${hour}:00:00.000Z`, creator: { id: 5, displayName: "Ann" }, creatorId: 5, seen: [VIEWER], attachments: [] });
const comments = [comment(71, "10", "Older words"), comment(72, "12", "Newest words")];
const loaded = (lastReadAt) => ({ comments, stacked: {}, lastReadAt, agentRunActivities: [] });
const draw = (onPhone, options) => drawFirstPicture({ task, onPhone, viewerId: VIEWER, query: "inboxFlow=true", ...options });

for (const onPhone of [false, true]) {
  const device = onPhone ? "phone" : "desktop";
  const commentBox = onPhone ? "Add a comment…" : "Tip: Hit CTRL+M to comment";

  test(`${device}: the first picture of a read ticket holds its comments and starts at the newest one`, () => {
    const page = draw(onPhone, { loadedComments: loaded("2026-12-01T13:00:00.000Z") });
    const thread = page.querySelector("[data-ticket-start]");
    assert.equal(thread.dataset.ticketStart, "bottom");
    assert.match(thread.textContent, /Older words[\s\S]*Newest words/);
    assert.doesNotMatch(thread.textContent, /One line: Newest words| NEW/);
    if (!onPhone) assert.match(thread.textContent, /One line: Older words/);
    assert.ok(page.body.textContent.includes(commentBox));
  });

  test(`${device}: the first picture of a ticket with an unread comment starts at that comment`, () => {
    const page = draw(onPhone, { loadedComments: loaded("2026-12-01T11:00:00.000Z") });
    assert.equal(page.querySelector("[data-ticket-start]").dataset.ticketStart, "firstUnread");
    const unread = page.querySelectorAll("[data-ticket-first-unread]");
    assert.equal(unread.length, 1);
    assert.match(unread[0].textContent, /1 NEW[\s\S]*Newest words/);
  });

  test(`${device}: a ticket whose comments are not loaded yet starts at its top`, () => {
    const page = draw(onPhone, {});
    assert.equal(page.querySelector("[data-ticket-start]"), null);
    assert.match(page.body.textContent, /Body/);
  });
}

test("a comment keeps room for its attachments, and a very long thread is left to the full page", () => {
  const file = { fileName: "plan.png", fileType: "image/png", fileSource: "https://files.test/plan.png" };
  const thread = (rows, onPhone) => draw(onPhone, { loadedComments: { ...loaded("2026-12-01T13:00:00.000Z"), comments: rows } }).querySelector("[data-ticket-start]");
  for (const onPhone of [false, true]) assert.match(thread([{ ...comments[1], attachments: [file] }], onPhone).textContent, /plan\.png/);
  assert.equal(thread(Array.from({ length: 41 }, (_, index) => comment(100 + index, "10", "Row")), false), null);
});

test("the first picture leaves out someone else's private agent, which the full page hides", () => {
  const rowsFor = (assignees) => drawFirstPicture({ task: { ...task, assignees }, onPhone: false, viewerId: VIEWER }).querySelector("[data-task-properties-rail]").textContent;
  assert.doesNotMatch(rowsFor([{ userId: 5, agentId: "agent-a" }]), /Agents/);
  assert.match(rowsFor([{ userId: VIEWER, agentId: "agent-a" }]), /Agents/);
  assert.match(rowsFor([{ userId: 5, agentId: "agent-a", agent: { id: "agent-a", displayName: "Helper" } }]), /AgentsHelper/);
});

test("the left menu of the page someone came from stays while the first picture shows", (t) => {
  const previous = Object.getOwnPropertyDescriptor(global, "document");
  t.after(() => { if (previous) Object.defineProperty(global, "document", previous); else delete global.document; });
  const menuShown = (from) => {
    Object.defineProperty(global, "document", { configurable: true, value: new JSDOM(from).window.document });
    return drawFirstPicture({ task, onPhone: false }).querySelector(".app-shell-rail")?.textContent;
  };
  assert.equal(menuShown('<aside class="app-shell-rail"><button>Inbox</button></aside>'), "Inbox");
  assert.equal(menuShown("<main></main>"), undefined);
});

function openRealPage(cachedComments) {
  let given;
  const Page = loadModule("src/components/Modals/SwipeUnread/EmbeddedTaskDetail.tsx", {
    "@/app/unauthorized/page": { default: () => null },
    "@/lib/navigation/cachedTaskDetail": { TaskAccessDeniedError: class extends Error {} },
    "@/lib/contexts/TaskDetail/TaskProvider": { TasksProvider: (props) => { given = props; return null; }, useTaskContext: () => ({}) },
    "@/lib/realtime/taskDetailRefresh": {},
    "@/app/detail/[...slug]/TaskDetailComp": { default: () => null },
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({ data: { commentsStacked: true, scrollSetting: "Bottom" } }) },
    "@/lib/constants": { default: { CommentsTQPrefixKey: "comments" } },
    "@/lib/contexts/TaskDetail/FollowersProvider": { FollowersProvider: ({ children }) => children },
    "@/lib/state": { useRecoilValue: () => ({ id: VIEWER }) },
    "@/store": { currentUserAtom: {} },
    "@/utils/api/Task Detail": {},
    "@/lib/taskDetailReads": { taskDetailReadKey: () => ["ticket"], TASK_DETAIL_READ_FRESH_MS: 0 },
  }).default;
  const client = new QueryClient();
  if (cachedComments) client.setQueryData(["comments", task.id], cachedComments);
  renderToString(React.createElement(QueryClientProvider, { client },
    React.createElement(Page, { taskId: task.id, projectId: task.projectId, uniqueIndex: task.uniqueIndex, initialTask: task, embedded: false })));
  client.clear();
  return { descriptionStart: given.descriptionStart, viewer: given.viewer };
}

test("the full page draws loaded comments at their real height right away, up to a long thread", () => {
  assert.deepEqual(openRealPage(loaded(null)), { descriptionStart: "server", viewer: { id: VIEWER } });
  const longThread = Array.from({ length: 41 }, (_, index) => comment(100 + index, "10", `Comment ${index}`));
  for (const cached of [undefined, { ...loaded(null), comments: longThread }]) {
    assert.deepEqual(openRealPage(cached), { descriptionStart: undefined, viewer: undefined });
  }
});
