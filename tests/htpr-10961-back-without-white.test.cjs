const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { QueryClient } = require("@tanstack/react-query");
const { loadModule } = require("./helpers/loadModule.cjs");

const ticket = { id: 42, projectId: 7049, uniqueIndex: 31, status: "Normal", title: "Card title", description_: { content: "<p>Card body</p>" }, totalComments: 0 };

async function openTicketFromBoard(t, { canHoldPicture = true, swipedBack = false } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project?id=7049" });
  const names = ["window", "document", "Event", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  Object.assign(global, { window: dom.window, document: dom.window.document, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  dom.window.HTMLElement.prototype.getClientRects = function () { return this.closest("[hidden]") ? [] : [{}]; };
  const later = [];
  const nativeSetTimeout = window.setTimeout.bind(window);
  Object.assign(window, {
    scrollTo: () => {},
    requestAnimationFrame: (draw) => setImmediate(draw),
    cancelAnimationFrame: clearImmediate,
    setTimeout: (done, delay) => delay >= 1000 ? later.push({ done, delay }) : nativeSetTimeout(done, delay),
    navigation: new window.EventTarget(),
  });
  const swap = { skipped: false, swapped: false };
  if (canHoldPicture) document.startViewTransition = (update) => {
    let begin;
    const ready = new Promise((resolve) => { begin = resolve; });
    swap.capture = async () => {
      await update();
      swap.swapped = true;
      begin();
    };
    return { ready, skipTransition: () => { swap.skipped = true; } };
  };
  window.addEventListener("popstate", (event) => window.dispatchEvent(new window.CustomEvent("cached-task-detail-popstate", { detail: event })), true);

  const routerCalls = [];
  let routerPath = "/project", route = React.createElement("div", { id: "kanban-page-container" }, "Board");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const cache = loadModule("src/lib/navigation/cachedTaskDetail.ts", { "@/lib/boardSync/revocationTombstone": { isBoardRevocationTombstoned: () => false } });
  const Page = () => React.createElement("article", { "data-task-detail-path": "/detail/project-7049/31" }, React.createElement("textarea", { id: "title-input", defaultValue: "Card title" }));
  const Navigation = loadModule("src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx", {
    "@/lib/state": { useRecoilValue: () => ({ id: 985 }) },
    "@/store": { currentUserAtom: "user" },
    "next/navigation": { usePathname: () => routerPath, useRouter: () => ({ replace: (url) => routerCalls.push(url), refresh: () => routerCalls.push("refresh") }) },
    "@tanstack/react-query": { useQueryClient: () => client },
    "@/lib/navigation/cachedTaskDetail": cache,
    "@/lib/analytics/productPerformance": { PRODUCT_PERFORMANCE_READY_EVENT: "ready" },
    "@/hooks/Task Detail/useTicketShell": { loadTicketShell: async () => {}, useTicketHydrated: () => true, useTicketShell: () => undefined },
    "@/components/Modals/SwipeUnread/EmbeddedTaskDetail": { __esModule: true, default: Page },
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
    await React.act(async () => { await run(); });
    for (let turn = 0; turn < 6; turn += 1) await React.act(() => new Promise((resolve) => setTimeout(resolve, 2)));
  };
  const draw = () => renderer.render(React.createElement(Navigation, { accountId: 985 }, route));
  await settle(draw);
  await settle(() => assert.ok(cache.openCachedTaskDetail({ queryClient: client, accountId: 985, projectId: 7049, uniqueIndex: 31, href: "/detail/project-7049/31", task: ticket })));
  routerPath = "/detail/project-7049/31";
  route = React.createElement(Page);
  await settle(draw);
  const goBack = () => settle(() => {
    const held = {};
    const leaving = Object.assign(new window.Event("navigate"), {
      navigationType: "traverse", canIntercept: true, hasUAVisualTransition: swipedBack,
      destination: { url: "https://app.hypertask.ai/project?id=7049" },
      intercept: ({ handler }) => { held.finished = handler().then(() => { swap.scrollReleased = true; }); },
    });
    window.navigation.dispatchEvent(leaving);
    window.history.replaceState({}, "", "/project?id=7049");
    window.dispatchEvent(new window.PopStateEvent("popstate", { state: {} }));
  });
  const visibleTicket = () => [...document.querySelectorAll("#title-input")].some((title) => !title.closest("[hidden]"));
  const visibleBoard = () => !!document.querySelector("#kanban-page-container") && !document.querySelector("#kanban-page-container").closest("[hidden]");
  return {
    swap, routerCalls, settle, goBack, visibleTicket, visibleBoard,
    boardArrives: () => settle(() => {
      routerPath = "/project";
      route = React.createElement("div", { id: "kanban-page-container" }, "Board");
      draw();
    }),
    aSecondPasses: () => settle(() => later.filter(({ delay }) => delay === 1000).forEach(({ done }) => done())),
  };
}

test("going back keeps the ticket's picture until the board is drawn", async (t) => {
  const page = await openTicketFromBoard(t);
  assert.ok(page.visibleTicket());
  await page.goBack();
  assert.ok(page.swap.capture, "the browser is asked to hold the old picture");
  assert.ok(page.visibleTicket(), "nothing changes before the old picture is taken");
  let swapping;
  await page.settle(() => { swapping = page.swap.capture(); });
  assert.equal(page.visibleTicket(), false);
  assert.deepEqual(page.routerCalls, ["/project?id=7049"]);
  assert.equal(page.swap.swapped, false, "an empty page must not be shown");
  assert.equal(page.swap.scrollReleased, undefined, "the board's scroll position waits for the board");
  await page.boardArrives();
  await page.settle(() => swapping);
  assert.ok(page.visibleBoard());
  assert.equal(page.swap.scrollReleased, true);
  assert.equal(page.swap.swapped, true);
  assert.equal(page.swap.skipped, true, "the board appears at once, without a fade");
});

test("the old picture is never held longer than a second", async (t) => {
  const page = await openTicketFromBoard(t);
  await page.goBack();
  assert.ok(page.swap.capture, "the browser is asked to hold the old picture");
  let swapping;
  await page.settle(() => { swapping = page.swap.capture(); });
  assert.equal(page.swap.swapped, false);
  await page.aSecondPasses();
  await page.settle(() => swapping);
  assert.equal(page.swap.swapped, true);
});

for (const [name, options] of [
  ["a browser that cannot hold a picture", { canHoldPicture: false }],
  ["a swipe the browser animates itself", { swipedBack: true }],
]) {
  test(`${name} still goes back to the board`, async (t) => {
    const page = await openTicketFromBoard(t, options);
    await page.goBack();
    assert.equal(page.swap.capture, undefined);
    assert.equal(page.visibleTicket(), false);
    await page.boardArrives();
    assert.ok(page.visibleBoard());
  });
}
