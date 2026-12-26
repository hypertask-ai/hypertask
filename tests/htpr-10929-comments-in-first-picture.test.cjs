const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const React = require("react");
const { loadModule } = require("./helpers/loadModule.cjs");
const { drawFirstPicture, firstPicture } = require("./helpers/firstPicture.cjs");

const { window } = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/detail/project-15/31" });

const VIEWER = 7;
const boardTicket = {
  id: 42, projectId: 15, uniqueIndex: 31, ticketNumber: "htpr-31", title: "Card title", section: "Doing",
  description_: { content: "<p>Body</p>" }, assignees: [], taskLabels: [], totalComments: 2,
};
const readBefore = { ...boardTicket, taskReadStates: [{ lastReadAt: "2026-12-01T13:00:00.000Z" }] };
const comment = (id, text) => ({ id: String(id), text: `<p>${text}</p>`, createdAt: "2026-12-01T10:00:00.000Z", creator: { id: 5, displayName: "Ann" }, creatorId: 5, seen: [VIEWER], attachments: [] });
const loaded = (comments) => ({ comments, stacked: {}, lastReadAt: "2026-12-01T13:00:00.000Z", agentRunActivities: [] });
const startOf = (page) => page.querySelector("[data-ticket-start]")?.dataset.ticketStart;
const waits = (page) => !!page.querySelector("[data-ticket-comments-loading]");

for (const onPhone of [false, true]) {
  const device = onPhone ? "phone" : "desktop";

  test(`${device}: a ticket read before opens at its end while its comments are still loading`, () => {
    const page = drawFirstPicture({ task: readBefore, onPhone });
    assert.equal(startOf(page), "bottom");
    assert.ok(waits(page));
  });

  test(`${device}: a ticket that is new to the viewer, or has no comments, opens at its top`, () => {
    for (const task of [boardTicket, { ...boardTicket, taskReadStates: [] }, { ...readBefore, totalComments: 0 }]) {
      const page = drawFirstPicture({ task, onPhone });
      assert.equal(startOf(page), undefined);
      assert.equal(waits(page), false);
    }
  });

  test(`${device}: a long thread keeps its end in view until the full page draws it`, () => {
    const page = drawFirstPicture({ task: readBefore, onPhone, loadedComments: loaded(Array.from({ length: 41 }, (_, index) => comment(100 + index, "Row"))) });
    assert.equal(startOf(page), "bottom");
    assert.ok(waits(page));
  });
}

test("someone who starts tickets at the top is not sent to the end", () => {
  assert.equal(startOf(drawFirstPicture({ task: readBefore, onPhone: true, scrollSetting: "None" })), undefined);
});

test("comments that arrive after the first picture are drawn into it and set the start", async (t) => {
  const before = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = require("react-dom/client");
  const starts = [];
  const picture = firstPicture({ task: boardTicket, onPhone: true }, { "@/lib/taskDetail/holdTicketStart": { FIRST_PAINT_THREAD_LIMIT: 40, startTicketInPlace: (standIn) => starts.push(standIn) } });
  const container = window.document.getElementById("root");
  const root = createRoot(container);
  t.after(async () => {
    await React.act(async () => root.unmount());
    for (const [name, property] of before) {
      if (property) Object.defineProperty(globalThis, name, property);
      else delete globalThis[name];
    }
  });
  await React.act(async () => root.render(picture.element));
  assert.doesNotMatch(container.textContent, /Newest words/);
  assert.deepEqual(starts, []);
  await React.act(async () => picture.commentsArrive(loaded([comment(71, "Older words"), comment(72, "Newest words")])));
  assert.match(container.textContent, /Older words[\s\S]*Newest words/);
  assert.equal(startOf(container), "bottom");
  assert.deepEqual(starts, [true]);
});

test("a board tells the first picture when the viewer last read each ticket, and nobody else's reading", async () => {
  let query;
  const prisma = {
    project: { findFirst: async () => ({ id: 15 }) },
    task: { findMany: async (args) => { query = args; return []; } },
  };
  const rows = async (tasks) => tasks;
  const getBoardTasks = loadModule("src/utils/controllers/projects/getBoardTasks.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (task) => task },
    "@/lib/ai/teamBillingSnapshotSelect": { teamBillingSnapshotSelect: {} },
    "@/utils/controllers/tasks/attachAgentStatus": { attachAgentStatus: rows },
    "@/utils/controllers/tasks/attachWaitingOnUsers": { attachWaitingOnUsers: rows },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": { attachOpenBlockingTasks: rows },
    "@/lib/savedViews/boardDefaultSubtasks": { boardDefaultShowsSubtasks: async () => false },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: (project) => project },
    "./getAllIncludes": {
      getBoardTaskInclude: () => ({}), getProjectIncludeWithoutTasks: () => ({}), getProjectViewInclude: () => ({}),
      getProjectWhere: () => ({}), getTaskWhere: () => ({}), projectBootstrapSelect: {}, taskBoardOmit: {},
    },
  }).default;
  assert.equal((await getBoardTasks(15, VIEWER, VIEWER)).status, 200);
  assert.deepEqual(query.include.taskReadStates, { where: { userId: VIEWER }, select: { lastReadAt: true } });
});
