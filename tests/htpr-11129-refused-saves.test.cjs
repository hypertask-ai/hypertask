const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { loadModule, loadSource, root } = require("./helpers/loadModule.cjs");
const { notifyInto } = require("./helpers/notify-error-toasts.cjs");

const { postJsonWithResponse, putJson } = loadModule("src/lib/httpClient.ts");
const refusals = [400, 403, 404, 409, 500];
const refuse = (status) => Response.json({ error: "Refused" }, { status });

function declaration(file, name, scope) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let found;
  (function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) found = node;
    ts.forEachChild(node, visit);
  })(source);
  assert.ok(found, `${file}: ${name}`);
  return loadSource(`module.exports = ({ ${Object.keys(scope).join(", ")} }) => { const ${found.getText(source)}; return ${name}; };`)(scope);
}

function addParent(updateTaskSingle, broadcasts = []) {
  return loadModule("src/lib/api/task-writes/add-parent.ts", {
    "./route": { taskWriteRoute: (options) => options },
    "@/lib/auth/sessionUserRecord": {},
    "@/lib/realtime/server": { broadcastBoardChange: (...args) => broadcasts.push(args) },
    "@/utils/controllers/tasks/single": { updateTaskSingle },
  }).POST.operation;
}

test("add-parent answers 400 when either task is missing and never writes", async () => {
  const operation = addParent(async () => assert.fail("must not write"));
  for (const body of [null, undefined, {}, { orphanId: 7 }, { parentId: 8 }]) {
    const response = await operation(body, { id: 3 });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "Missing Required Data" });
  }
});

test("add-parent answers 500 without leaking the error when the write throws", async (t) => {
  t.mock.method(console, "error", () => {});
  const broadcasts = [];
  const operation = addParent(async () => { throw new Error("database password"); }, broadcasts);
  const response = await operation({ orphanId: 7, parentId: 8 }, { id: 3 });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { message: "Internal server error" });
  assert.deepEqual(broadcasts, []);
});

test("undoing an inbox archive rejects when the server refuses", async (t) => {
  t.mock.method(console, "log", () => {});
  const { UndoInboxArchive } = loadModule("src/utils/undoActions/helperFuncs.ts", {
    "@/lib/realtime/client": { realtimeEchoHeaders: () => ({ "X-Socket-Id": "123.456" }) },
    "../api/global": { default: {} },
  });
  const data = { currentUser: { id: 985 }, notification: { id: 20, taskId: 12, type: "Mentioned" } };
  const fetchMock = t.mock.method(global, "fetch", async () => Response.json({ id: 20 }));
  await UndoInboxArchive(data);
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "/api/notifications/markAsDone");
  assert.equal(options.method, "POST");
  assert.equal(options.headers.get("X-Socket-Id"), "123.456");
  assert.deepEqual(JSON.parse(options.body), { id: 20, taskId: 12, userId: 985, type: "Mentioned" });
  for (const status of refusals) {
    fetchMock.mock.mockImplementation(async () => refuse(status));
    await assert.rejects(UndoInboxArchive(data), (error) => error.response.status === status);
  }
});

test("a refused unarchive tells the user and leaves the archived list alone", async (t) => {
  const refetches = [];
  const toasts = [];
  const markAsUnarchive = declaration("src/app/archived/ArchivedTasksComp.tsx", "markAsUnarchive", {
    putJson,
    notifyError: notifyInto(toasts),
    queryClient: { refetchQueries: ({ queryKey }) => refetches.push(queryKey) },
  });
  const fetchMock = t.mock.method(global, "fetch", async () => Response.json({ id: 12 }));
  await markAsUnarchive({ id: 12 });
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "/api/tasks/single");
  assert.equal(options.method, "PUT");
  assert.deepEqual(JSON.parse(options.body), { newTask: { id: 12, status: "Normal" } });
  assert.deepEqual(refetches.splice(0), [["archived"], ["archivedMeta"]]);
  assert.deepEqual(toasts, []);
  for (const status of refusals) {
    fetchMock.mock.mockImplementation(async () => refuse(status));
    await markAsUnarchive({ id: 12 });
    assert.equal(toasts.splice(0).length, 1);
    assert.deepEqual(refetches, []);
  }
});

function commentSave() {
  const successes = [];
  const failures = [];
  const relations = [];
  const link = { urlString: "https://example.invalid", title: "Example" };
  const createComment = declaration("src/hooks/Task Detail/CommentAndDescriptionHooks/useSaveContent.ts", "createComment", {
    postJsonWithResponse: async (url, body) => {
      if (url === "/api/comments/create") return { data: { id: 77 } };
      assert.equal(url, "/api/urls/addIntoTask");
      assert.deepEqual(body, { urlsToAdd: [link], commentId: 77, title: "Task" });
      return postJsonWithResponse(url, body);
    },
    notifyError: notifyInto(failures),
    toast: (message) => successes.push(message),
    resolveHyperMentionComposition: () => ({ taskId: 12, ownerId: 985, projectId: 15, taskIds: [12] }),
    uploadAttachmentsComments: async () => ({ AttachmentObjectsToPush: [], AttachmentUrls: [] }),
    addRelationsHandler: (added) => relations.push(added),
    currentTask: { id: 12, userId: 985, title: "Task" },
    currentProject: { id: 15 },
    currentUser: { id: 985 },
    comments: [],
    setComments() {},
    setUploadingComments() {},
    invalidateUserDrafts() {},
    focusOn() {},
    createdCommentEntry: (data) => data,
    commentStackMap: () => ({}),
    queryClient: { getQueryData() {}, setQueryData() {} },
    globalConstants: {},
    window: { dispatchEvent() {} },
    LEARN_TUTORIAL_COMMENT_SAVED_EVENT: "comment-saved",
    console: { log() {} },
    _mbl: false,
  });
  const save = () => createComment({ html: "<p>Hi</p>", urls: [link], relations: ["relation"] }, "<p>Hi</p>", "", [], 1);
  return { save, successes, failures, relations };
}

test("a comment whose links save shows success once", async (t) => {
  t.mock.method(global, "fetch", async () => Response.json([]));
  const fx = commentSave();
  await fx.save();
  assert.deepEqual(fx.successes, ["Comment added successfully!"]);
  assert.deepEqual(fx.failures, []);
});

test("a comment whose links are refused shows a failure and never success", async (t) => {
  for (const status of [300, 500]) {
    t.mock.method(global, "fetch", async () => refuse(status));
    const fx = commentSave();
    await fx.save();
    assert.deepEqual(fx.successes, []);
    assert.deepEqual(fx.failures, ["Your comment was saved, but its links and attachments were not."]);
    assert.deepEqual(fx.relations, [["relation"]], "the saved comment keeps its ticket relations");
  }
});
