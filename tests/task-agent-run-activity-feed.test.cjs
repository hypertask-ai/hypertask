const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createJiti } = require("jiti");
const { stubModule: stubCached, reloadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

const root = path.resolve(__dirname, "..");
const load = (relativePath) =>
  createJiti(__filename, {
    alias: { "@": path.join(root, "src") },
    interopDefault: true,
  })(path.join(root, relativePath));

const { mergeTaskThreadFeed, safeAgentRunActivityLink } = load(
  "src/lib/agentRuns/taskActivityFeed.ts",
);

const stubContext = { after() {} };
let routeLoadId = 0;
const stub = (relativePath, exports) => {
  stubCached(stubContext, relativePath, exports);
};

const loadCommentsRoute = ({ getSessionUser, commentsGetByTask }) => {
  stub("src/lib/auth/getSessionUser.ts", { getSessionUser });
  stub("src/utils/controllers/comments/getByTask.ts", {
    __esModule: true,
    default: commentsGetByTask,
  });
  const filename = path.join(root, "src/app/api/comments/getByTask/route.ts");
  reloadModule("src/app/api/comments/getByTask/route.ts");
  return callAppRoute(createJiti(
    path.join(root, `tests/task-agent-run-activity-feed-${++routeLoadId}.cjs`),
    { alias: { "@": path.join(root, "src") }, interopDefault: true },
  )(filename));
};

const responseRecorder = () => {
  const result = { status: null, body: null, headers: {} };
  const response = {
    setHeader(name, value) {
      result.headers[name] = value;
      return response;
    },
    status(status) {
      result.status = status;
      return response;
    },
    json(body) {
      result.body = body;
      return response;
    },
  };
  return { response, result };
};

const comment = (id, createdAt, activity = null) => ({
  id: String(id),
  createdAt,
  activity,
});
const runActivity = (id, type, createdAt, options = null) => ({
  id,
  runId: "run-1",
  type,
  text: id,
  link: null,
  options,
  selectedOption: null,
  selectedAt: null,
  selectedBy: null,
  createdAt,
});

test("task thread feed merges chronologically without changing comment indexes", () => {
  const comments = [
    comment(10, "2026-09-04T10:00:00.000Z"),
    comment(11, "2026-09-04T10:02:00.000Z", { type: "TaskMoved" }),
    comment(12, "2026-09-04T10:04:00.000Z"),
  ];
  const activities = [
    runActivity("thought", "thought", "2026-09-04T10:01:00.000Z"),
    runActivity("response", "response", "2026-09-04T10:03:00.000Z"),
    runActivity("error", "error", "2026-09-04T10:03:30.000Z"),
  ];

  assert.deepEqual(
    mergeTaskThreadFeed(comments, activities, false).map((item) => [
      item.kind,
      item.kind === "comment" ? item.commentIndex : item.activityIndex,
    ]),
    [
      ["comment", 0],
      ["agent-activity", 0],
      ["agent-activity", 2],
      ["comment", 2],
    ],
  );
  assert.deepEqual(
    mergeTaskThreadFeed(comments, activities, true).map(({ id }) => id),
    [
      "comment-10",
      "agent-activity-thought",
      "comment-11",
      "agent-activity-error",
      "comment-12",
    ],
  );
});

test("quiet activity rows follow the history toggle but keep questions visible", () => {
  const activities = [
    runActivity("thought", "thought", "2026-09-17T10:00:00.000Z"),
    runActivity(
      "question",
      "elicitation",
      "2026-09-17T10:01:00.000Z",
      [{ value: "yes", label: "Yes" }],
    ),
    runActivity("error", "error", "2026-09-17T10:02:00.000Z"),
  ];

  assert.deepEqual(
    mergeTaskThreadFeed([], activities, false, false).map(({ id }) => id),
    [
      "agent-activity-thought",
      "agent-activity-question",
      "agent-activity-error",
    ],
    "legacy feed without quiet rows",
  );
  assert.deepEqual(
    mergeTaskThreadFeed([], activities, false, true).map(({ id }) => id),
    ["agent-activity-question"],
  );
  assert.deepEqual(
    mergeTaskThreadFeed([], activities, true, true).map(({ id }) => id),
    [
      "agent-activity-thought",
      "agent-activity-question",
      "agent-activity-error",
    ],
  );
});

test("task activity links allow only http and https", () => {
  assert.equal(
    safeAgentRunActivityLink("https://example.com/result"),
    "https://example.com/result",
  );
  assert.equal(safeAgentRunActivityLink("javascript:alert(1)"), null);
  assert.equal(safeAgentRunActivityLink("ftp://example.com/result"), null);
  assert.equal(safeAgentRunActivityLink("data:text/html,unsafe"), null);
  assert.equal(safeAgentRunActivityLink("not a url"), null);
});

test("comments route rejects unsigned identity and sets private cache headers", async () => {
  let controllerCalls = 0;
  const handler = loadCommentsRoute({
    getSessionUser: async () => null,
    commentsGetByTask: async () => {
      controllerCalls += 1;
      return { status: 200, json: {} };
    },
  });
  const { response, result } = responseRecorder();

  await handler(
    {
      method: "GET",
      query: { taskId: "6122" },
      headers: { cookie: "nookies_user=6" },
    },
    response,
  );

  assert.equal(result.status, 401);
  assert.equal(controllerCalls, 0);
  assert.equal(result.headers["cache-control"], "private, no-store");
  assert.equal(result.headers.vary, "Cookie");
});

test("comments route passes the signed session user to the controller", async () => {
  let controllerArgs = null;
  const handler = loadCommentsRoute({
    getSessionUser: async (headers) => {
      assert.equal(headers.get("cookie"), "ht_session=signed");
      return { userId: 42 };
    },
    commentsGetByTask: async (...args) => {
      controllerArgs = args;
      return { status: 200, json: { comments: [] } };
    },
  });
  const { response, result } = responseRecorder();

  await handler(
    {
      method: "GET",
      query: { taskId: "6122" },
      headers: { cookie: "ht_session=signed" },
    },
    response,
  );

  assert.deepEqual(controllerArgs, [42, "6122"]);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { comments: [] });
});
