const { readRefactoredSource } = require("../src/app/detail/[...slug]/taskDetailTestSources.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const transport = {};
const { markTaskSeen } = require("./helpers/loadModule.cjs").loadModule("src/utils/api/Task Detail/markTaskSeen.ts", { "@/lib/httpClient": { postJsonWithResponse: (...args) => transport.post(...args) } });

const root = path.resolve(__dirname, "..");



test("HTPR-6047: TaskDetailComp does not hold its own comments query", () => {
  const src = readRefactoredSource(
    path.join(__dirname, "..", "src/app/detail/[...slug]/TaskDetailComp.tsx"),
    "utf8",
  );
  assert.ok(
    !/useGetAllComments\s*\(/.test(src),
    "TaskDetailComp must not call useGetAllComments directly - it duplicates DescriptionAndCommentsProvider's query",
  );
  assert.ok(
    /queryClient\.refetchQueries\(\{\s*queryKey:\s*\[globalConstants\.CommentsTQPrefixKey/.test(
      src,
    ),
    "the comment-list refetch trigger must reach the shared query by key, not hold its own observer",
  );
});

test("HTPR-6047: fetchCommentsHelper reads preferences from the shared React Query cache", () => {
  const src = readRefactoredSource(
    path.join(__dirname, "..", "src/utils/api/Task Detail/index.ts"),
    "utf8",
  );
  assert.ok(
    /queryClient\.ensureQueryData\(\{\s*queryKey:\s*USER_PREFERENCES_QUERY_KEY/.test(
      src,
    ),
    "fetchCommentsHelper must fetch preferences via the shared USER_PREFERENCES_QUERY_KEY cache entry",
  );
  assert.ok(
    !/prefMemo/.test(src),
    "the old standalone preferences memo must be gone, not left running alongside the shared cache",
  );
});

test("task detail uses the shared seen-request helper exactly once", () => {
  const src = readRefactoredSource(
    path.join(
      root,
      "src/hooks/Task Detail/CommentAndDescriptionHooks/useCommentAndDescriptions.ts",
    ),
    "utf8",
  );

  assert.equal(src.match(/markTaskSeen\(/g)?.length, 1);
  assert.doesNotMatch(
    src,
    /axios\.post\("\/api\/(?:notifications\/getByTask|comments\/updateSeen)"/,
    "the hook must not start another notification write outside the tested helper",
  );
});

test("task seen requests choose one endpoint", async (t) => {
  const originalPost = transport.post;
  const calls = [];
  t.after(() => {
    transport.post = originalPost;
  });
  transport.post = async (...args) => {
    calls.push(args);
    return { status: 200 };
  };

  const state = { key: null, request: null };
  await markTaskSeen(state, 7, 42, []);
  await markTaskSeen(state, 7, 42, [10, 11]);

  assert.deepEqual(calls, [
    ["/api/notifications/getByTask", { taskId: 42 }],
    ["/api/comments/updateSeen", { commentIds: [10, 11], taskId: 42 }],
  ]);
});

test("duplicate task seen requests share one write per screen state", async (t) => {
  const originalPost = transport.post;
  const calls = [];
  let releaseFirst;
  let holdFirst = true;
  t.after(() => {
    transport.post = originalPost;
  });
  transport.post = (...args) => {
    calls.push(args);
    if (!holdFirst) return Promise.resolve({ status: 200 });
    return new Promise((resolve) => {
      releaseFirst = () => resolve({ status: 200 });
    });
  };

  const firstState = { key: null, request: null };
  const secondState = { key: null, request: null };
  const first = markTaskSeen(firstState, 7, 42, [11, 10]);
  const duplicate = markTaskSeen(secondState, "7", 42, ["10", "11"]);

  assert.equal(calls.length, 1, "parallel owners must share the network write");
  holdFirst = false;
  releaseFirst();
  await Promise.all([first, duplicate]);

  await markTaskSeen(firstState, 7, 42, [10, 11]);
  assert.equal(calls.length, 1, "the same screen state must retain success");

  await markTaskSeen({ key: null, request: null }, 7, 42, [10, 11]);
  await markTaskSeen(firstState, 7, 43, [10, 11]);
  await markTaskSeen(firstState, 7, 42, [10, 11]);
  await markTaskSeen(firstState, 8, 42, [10, 11]);
  assert.equal(
    calls.length,
    5,
    "new screens, task navigation, and account changes must start fresh writes",
  );
});

test("failed task seen requests retry without clearing newer state", async (t) => {
  const originalPost = transport.post;
  const calls = [];
  let rejectFirst;
  t.after(() => {
    transport.post = originalPost;
  });
  transport.post = (...args) => {
    calls.push(args);
    if (calls.length > 1) return Promise.resolve({ status: 200 });
    return new Promise((_, reject) => {
      rejectFirst = reject;
    });
  };

  const state = { key: null, request: null };
  const failed = markTaskSeen(state, 7, 42, [10]);
  const failedAssertion = assert.rejects(
    failed,
    (error) => error?.code === "ECONNABORTED",
  );
  await markTaskSeen(state, 7, 43, [10]);

  const timeout = Object.assign(new Error("timeout exceeded"), {
    code: "ECONNABORTED",
  });
  rejectFirst(timeout);
  await failedAssertion;

  await markTaskSeen(state, 7, 43, [10]);
  assert.equal(calls.length, 2, "an older failure must not clear newer success");

  await markTaskSeen(state, 7, 42, [10]);
  assert.equal(calls.length, 3, "the failed identity must remain retryable");
});

test("HTPR-6047: FollowersProvider mounts inside the ticket document boundary", () => {
  const src = readRefactoredSource(
    path.join(__dirname, "..", "src/app/detail/[...slug]/page.tsx"),
    "utf8",
  );
  const boundaryOpen = src.indexOf("<TicketDocumentBoundary>");
  const providerOpen = src.indexOf("<FollowersProvider>");
  const providerClose = src.indexOf("</FollowersProvider>");
  const boundaryClose = src.lastIndexOf("</TicketDocumentBoundary>");
  assert.ok(
    boundaryOpen >= 0 && providerOpen > boundaryOpen,
    "<FollowersProvider> must open after <TicketDocumentBoundary> opens",
  );
  assert.ok(
    providerClose >= 0 && providerClose < boundaryClose,
    "</FollowersProvider> must close before </TicketDocumentBoundary> closes",
  );
});
