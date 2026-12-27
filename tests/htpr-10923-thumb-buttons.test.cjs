const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const icon = () => null;

function setup(inInbox) {
  const pressed = [];
  const Actions = loadModule("src/components/PageComponents/TaskDetail/PhoneTicket/PhoneTicketActions.tsx", {
    react: React,
    "lucide-react": { Plus: icon, Sparkles: icon },
    "@/lib/state": { useSetRecoilState: () => (value) => pressed.push(value) },
    "@/store": {},
    "@/lib/IconsLocal": { ArchiveNotificationIcon: icon },
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ openAIChatInterface: () => pressed.push("chat") }) },
    "@/hooks/Task Detail/useArchiveAndNavigate": { __esModule: true, default: () => ({ navigateToNextTask() {} }) },
    "../TaskOptions/RemindMeTaskDetail": { __esModule: true, default: ({ children }) => React.createElement("button", null, children) },
  }).default;
  const page = new JSDOM(renderToString(React.createElement(Actions, { inInbox }))).window.document;
  const names = [...page.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent);
  return { Actions, names, pressed };
}

test("Ask AI and New task stay on every phone ticket, beside Snooze on an inbox ticket", () => {
  assert.deepEqual(setup(false).names, ["Ask AI", "New task"]);
  assert.deepEqual(setup(true).names, ["Snooze", "Remove notification", "Ask AI", "New task"]);
});

test("Ask AI opens the chat and New task opens the new task window", (t) => {
  const { Actions, pressed } = setup(false);
  const dom = new JSDOM('<div id="root"></div>');
  const before = { window: global.window, document: global.document };
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  t.after(() => Object.assign(global, before));
  const root = require("react-dom/client").createRoot(dom.window.document.getElementById("root"));
  React.act(() => root.render(React.createElement(Actions, { inInbox: false })));
  for (const name of ["Ask AI", "New task"]) React.act(() => dom.window.document.querySelector(`[aria-label="${name}"]`).click());
  React.act(() => root.unmount());
  assert.deepEqual(pressed, ["chat", { show: true }]);
});
