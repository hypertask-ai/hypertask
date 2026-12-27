const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { QueryClient } = require("@tanstack/react-query");
const { loadModule } = require("./helpers/loadModule.cjs");

const COMMENTS = loadModule("src/lib/constants/index.ts").default.CommentsTQPrefixKey;
const user = { id: 985, displayName: "QA user" };
const readBefore = { id: 42, projectId: 7049, uniqueIndex: 31, status: "Normal", title: "Card title", description_: { content: "<p>Card body</p>" }, totalComments: 3, taskReadStates: [{ lastReadAt: "2026-12-26T10:00:00.000Z" }] };

async function tapCard(t, { task = readBefore, commentsAlreadyHere = false, scrollSetting = "Bottom" } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project?id=7049" });
  const names = ["window", "document", "Event", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  Object.assign(global, { window: dom.window, document: dom.window.document, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  const waits = [];
  Object.assign(window, {
    scrollTo: () => {},
    requestAnimationFrame: (draw) => setImmediate(draw),
    cancelAnimationFrame: clearImmediate,
    setTimeout: (done, delay) => waits.push({ done, delay }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const cache = loadModule("src/lib/navigation/cachedTaskDetail.ts", { "@/lib/boardSync/revocationTombstone": { isBoardRevocationTombstoned: () => false } });
  const Navigation = loadModule("src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx", {
    "@/lib/state": { useRecoilValue: () => user },
    "@/store": { currentUserAtom: "user" },
    "next/navigation": { usePathname: () => "/project", useRouter: () => ({ replace: () => assert.fail("opening a card must not ask the server for the page") }) },
    "@tanstack/react-query": { useQueryClient: () => client },
    "@/lib/navigation/cachedTaskDetail": cache,
    "@/lib/analytics/productPerformance": { PRODUCT_PERFORMANCE_READY_EVENT: "ready" },
    "@/lib/telemetry/reportClientError": { reportClientError: () => {} },
    "@/components/PageComponents/TaskDetail/InstantTicketShell": { __esModule: true, default: () => React.createElement("main", null, "First picture") },
    "@/components/Modals/SwipeUnread/EmbeddedTaskDetail": { __esModule: true, default: () => React.createElement("main", null, "Full page") },
  }).default;
  const renderer = createRoot(document.getElementById("root"));
  t.after(async () => {
    await React.act(async () => renderer.unmount());
    client.clear();
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  });
  const settle = async (run = () => {}) => {
    await React.act(async () => run());
    for (let turn = 0; turn < 6; turn += 1) await React.act(() => new Promise((resolve) => setImmediate(resolve)));
  };
  await settle(() => renderer.render(React.createElement(Navigation, { accountId: 985 }, "Board")));
  const request = {};
  client.setQueryData(["user-preferences"], { scrollSetting });
  if (commentsAlreadyHere) client.setQueryData([COMMENTS, task.id], { comments: [] });
  else client.prefetchQuery({ queryKey: [COMMENTS, task.id], queryFn: () => new Promise((arrive, fail) => Object.assign(request, { arrive, fail })) });
  await settle(() => assert.ok(cache.openCachedTaskDetail({ queryClient: client, accountId: 985, projectId: 7049, uniqueIndex: 31, href: "/detail/project-7049/31", task })));
  return { screen: () => document.body.textContent, settle, request, longestWait: () => waits.filter(({ delay }) => delay === 4000).forEach(({ done }) => done()) };
}

test("the first picture stays until a slow ticket's comments have arrived", async (t) => {
  const { screen, settle, request } = await tapCard(t);
  assert.equal(screen(), "First picture", "the full page would show the description's end and then jump to the newest comment");
  await settle(() => request.arrive({ comments: [] }));
  assert.equal(screen(), "Full page");
});

test("the full page takes over when the comments fail", async (t) => {
  const { screen, settle, request } = await tapCard(t);
  await settle(() => request.fail(new Error("offline")));
  assert.equal(screen(), "Full page");
});

test("the full page never waits longer than four seconds", async (t) => {
  const { screen, settle, longestWait } = await tapCard(t);
  assert.equal(screen(), "First picture");
  await settle(longestWait);
  assert.equal(screen(), "Full page");
});

for (const [name, options] of [
  ["whose comments are already here", { commentsAlreadyHere: true }],
  ["without comments", { task: { ...readBefore, totalComments: 0 } }],
  ["of a reader whose tickets open at the top", { scrollSetting: "None" }],
  ["that is new to the reader and opens at its top", { task: { ...readBefore, taskReadStates: [] } }],
]) {
  test(`a ticket ${name} opens in full right away`, async (t) => {
    const { screen } = await tapCard(t, options);
    assert.equal(screen(), "Full page");
  });
}
