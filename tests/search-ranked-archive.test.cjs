const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { stubModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const calls = [];
let commentOnly = false;
const archivedTask = {
  id: "39321",
  ticketNumber: "HTPR-6365",
  title:
    "Mobile task view shows the blue inbox icon on tasks that are not in the inbox",
  descriptionText: "",
  projectId: 15,
  creatorName: "Valentin",
  status: "Archive",
  updatedAt: "2026-09-10T10:00:00.000Z",
  uniqueIndex: 6365,
  projectTitle: "Hypertask Product",
};
const openTask = {
  id: "39360",
  ticketNumber: "HTPR-6372",
  title: "Search ranking returns unrelated tickets for plain queries",
  descriptionText: "",
  projectId: 15,
  creatorName: "Valentin",
  status: "Normal",
  updatedAt: "2026-09-14T12:00:00.000Z",
  uniqueIndex: 6372,
  projectTitle: "Hypertask Product",
};
const openComment = {
  id: "1",
  taskId: "39360",
  commentText: "inbox icon returns HTPR-6365 first",
  creatorName: "QA",
  projectId: 15,
  createdAt: "2026-09-14T14:00:00.000Z",
  taskProjectId: 15,
  taskProjectTitle: "Hypertask Product",
  taskTicketNumber: "HTPR-6372",
  taskTitle: "Search ranking returns unrelated tickets for plain queries",
  taskStatus: "Normal",
  taskUpdatedAt: "2026-09-14T12:00:00.000Z",
  taskUniqueIndex: 6372,
};
function rowsForStatus(status, archivedRows, openRows) {
  if (status === "Archive") return archivedRows;
  if (status === "Normal") return openRows;
  return [...archivedRows, ...openRows];
}
const loadDocuments = (t) => {
  stubModule(t, "src/utils/controllers/turbopuffer/turbopufferHelper.ts", {
    searchTasks: async (params) => {
      calls.push(["searchTasks", params]);
      return commentOnly ? [] : rowsForStatus(params.status, [archivedTask], [openTask]);
    },
    searchComments: async (params) => {
      calls.push(["searchComments", params]);
      return rowsForStatus(params.status, [], [openComment]);
    },
  });
  const jiti = require("jiti")(__filename, {
    alias: { "@": path.join(root, "src") },
    cache: false,
    interopDefault: true,
  });
  return jiti(path.join(root, "src/utils/controllers/search/document.ts"))
    .turbopufferGetDocuments;
};

test("ranked search fetches archived rows and still pins the title match", async (t) => {
  const turbopufferGetDocuments = loadDocuments(t);
  calls.length = 0;
  const result = await turbopufferGetDocuments("inbox icon", [15], "Normal", {
    contextProjectId: 15,
    applyRelevanceCut: true,
  });
  assert.equal(result.status, 200);
  assert.equal(result.processedData.All[0].ticketNumber, "HTPR-6365");
  assert.equal(result.tabs.includes("Open"), false);
  assert.ok(
    calls.some(
      ([name, params]) => name === "searchTasks" && params.status === "Normal"
    )
  );
  assert.ok(
    calls.some(
      ([name, params]) =>
        name === "searchTasks" &&
        params.status === "Archive" &&
        params.projectId === 15
    )
  );
});

test("archived-only ranked search keeps the archive filter", async (t) => {
  const turbopufferGetDocuments = loadDocuments(t);
  calls.length = 0;
  const result = await turbopufferGetDocuments("inbox icon", [15], "Archive", {
    contextProjectId: 15,
    applyRelevanceCut: true,
  });
  assert.ok(
    calls.some(
      ([name, params]) => name === "searchTasks" && params.status === "Archive"
    )
  );
  assert.ok(
    calls.every(
      ([name, params]) => name !== "searchTasks" || params.status === "Archive"
    )
  );
  assert.deepEqual(
    result.processedData.All.map((hit) => hit.ticketNumber),
    ["HTPR-6365"]
  );
});

test("ranked ticket search pins an archived ticket first", async (t) => {
  const turbopufferGetDocuments = loadDocuments(t);
  const result = await turbopufferGetDocuments("HTPR-6365", [15], "Normal", {
    contextProjectId: 15,
    applyRelevanceCut: true,
  });
  assert.equal(result.status, 200);
  assert.equal(result.processedData.All[0].ticketNumber, "HTPR-6365");
});

console.log("ranked archive search checks passed");

test('free-text comment results return the indexed author only for match highlights', async (t) => {
  const turbopufferGetDocuments = loadDocuments(t);
  commentOnly = true;
  try {
    const legacy = await turbopufferGetDocuments('inbox icon', [15], 'Normal');
    const off = await turbopufferGetDocuments('inbox icon', [15], 'Normal', { matchHighlightsEnabled: false });
    assert.equal(JSON.stringify(off), JSON.stringify(legacy));
    calls.length = 0;
    const on = await turbopufferGetDocuments('inbox icon', [15], 'Normal', { matchHighlightsEnabled: true });
    assert.equal(on.processedData.All[0].searchMatch.commentAuthor, 'QA');
    assert.equal(on.processedData.All[0].commentText, openComment.commentText);
    assert.equal(calls.length, 2, 'author uses the indexed row, not another query');
  } finally {
    commentOnly = false;
  }
});
