const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { QueryClient } = require("@tanstack/react-query");
const { loadModule } = require("./helpers/loadModule.cjs");

const FOLDER = "src/components/PageComponents/TaskDetail";
const phone = React.createContext(false);
const user = { id: 985, displayName: "QA user" };
const task = {
  id: 42, projectId: 7049, uniqueIndex: 31, status: "Normal", ticketNumber: "qasa-31", title: "Card title", section: "Doing",
  description_: { content: "<p>Card <strong>body</strong></p>", attachments: [] }, createdAt: new Date().toISOString(),
  project: { id: 7049, title: "QA Sandbox", timeTrackingEnabled: true }, user, assignees: [], taskLabels: [], subTasks: [],
};
const shared = {
  "@/lib/contexts/mobileContext": { MobileViewContext: phone },
  "@/lib/state": { useRecoilValue: (atom) => (atom === "rail" ? true : user) },
  "@/store": { appShellRailAtom: "rail", currentUserAtom: "user" },
};
const nothing = { __esModule: true, default: () => null };

function drawTitleBar(ticket, onPhone) {
  const TitleBar = loadModule(`${FOLDER}/TopRow/TaskDetailTitleContainer.tsx`, {
    ...shared,
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => ({ currentTask: ticket, parsedTask: "{}", cachedLayout: false }) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/hooks/General/useCopyURL": { __esModule: true, default: () => ({}) },
    "@/components/Common/Tooltip": nothing,
    "@/components/Modals/Sheets/SummarySheet": { TaskSummaryMobile: ({ markdown }) => markdown },
    "../TaskOptions/TaskOptions": nothing, "./TaskTitle": nothing, "./SubtaskLink": nothing, "./MobileTaskDueDate": nothing,
    "./TaskSummary": { __esModule: true, default: ({ taskSummary }) => taskSummary },
  }).default;
  const html = renderToString(React.createElement(phone.Provider, { value: onPhone }, React.createElement(TitleBar, { toggleDueDate: () => {} })));
  return new JSDOM(html).window.document;
}

for (const onPhone of [false, true]) {
  test(`${onPhone ? "phone" : "desktop"}: the title bar holds the summary's place until the full ticket arrives`, () => {
    assert.ok(drawTitleBar(task, onPhone).querySelector("[data-task-summary-slot]"), "a ticket from the board has not loaded its summary yet");
    const loaded = drawTitleBar({ ...task, Task_Summary: [{ content: "What this is" }] }, onPhone);
    assert.equal(loaded.querySelector("[data-task-summary-slot]"), null);
    assert.equal(loaded.body.textContent, "What this is");
    assert.equal(drawTitleBar({ ...task, Task_Summary: [] }, onPhone).querySelector("[data-task-summary-slot]"), null, "no gap when there is no summary");
  });
}

test("the board stays on screen until the first page is ready to draw", async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project?id=7049" });
  const names = ["window", "document", "Event", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  Object.assign(global, { window: dom.window, document: dom.window.document, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(window, { scrollTo: () => {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
  const client = new QueryClient();
  t.after(() => {
    client.clear();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
    dom.window.close();
  });
  const cache = loadModule("src/lib/navigation/cachedTaskDetail.ts", { "@/lib/boardSync/revocationTombstone": { isBoardRevocationTombstoned: () => false } });
  let arrive;
  const firstPage = Object.assign(new Promise((resolve) => {
    arrive = () => resolve({ default: () => React.createElement("main", { id: "first-page" }) });
  }), { __esModule: true });
  const stubs = {
    ...shared,
    "next/navigation": { usePathname: () => "/project", useRouter: () => ({ replace: () => assert.fail("opening a card must not ask the server for the page") }) },
    "@tanstack/react-query": { useQueryClient: () => client },
    "@/hooks/useFlag": { useFlag: () => true },
    "@/lib/navigation/cachedTaskDetail": cache,
    "@/lib/analytics/productPerformance": { PRODUCT_PERFORMANCE_READY_EVENT: "ready" },
    "@/components/PageComponents/TaskDetail/InstantTicketShell": firstPage,
    "@/components/Modals/SwipeUnread/EmbeddedTaskDetail": Object.assign(new Promise(() => {}), { __esModule: true }),
  };
  const Navigation = loadModule(`${FOLDER}/CachedTaskDetailNavigation.tsx`, stubs).default;
  const renderer = createRoot(document.getElementById("root"));
  await React.act(async () => renderer.render(React.createElement(Navigation, { accountId: 985 }, React.createElement("div", { id: "board" }))));
  await React.act(async () => cache.openCachedTaskDetail({ queryClient: client, accountId: 985, projectId: 7049, uniqueIndex: 31, href: "/detail/project-7049/31", task }));
  assert.ok(document.querySelector("#board"), "no bare page in between");
  await React.act(async () => { arrive(); await firstPage; });
  assert.ok(document.querySelector("#first-page"));
  assert.equal(document.querySelector("#board"), null);
  await React.act(async () => renderer.unmount());
});
