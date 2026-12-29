const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const icon = () => null;

function setup() {
  const pressed = [];
  const { default: Actions, PhoneTicketInboxActions } = loadModule("src/components/PageComponents/TaskDetail/PhoneTicket/PhoneTicketActions.tsx", {
    react: React,
    "lucide-react": { Plus: icon, Sparkles: icon },
    "@/lib/state": { useSetRecoilState: () => (value) => pressed.push(value) },
    "@/store": {},
    "@/lib/IconsLocal": { ArchiveNotificationIcon: icon },
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ openAIChatInterface: () => pressed.push("chat") }) },
    "@/hooks/Task Detail/useArchiveAndNavigate": { __esModule: true, default: () => ({ navigateToNextTask() {} }) },
    "../TaskOptions/RemindMeTaskDetail": { __esModule: true, default: ({ children }) => React.createElement("button", null, children) },
  });
  return { Actions, PhoneTicketInboxActions, pressed };
}

const draw = (component) => new JSDOM(renderToString(React.createElement(component))).window.document;

test("Ask AI and New task are named icons without visible words, so they fit beside the comment box", () => {
  const page = draw(setup().Actions);
  assert.deepEqual([...page.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")), ["Ask AI", "New task"]);
  assert.equal(page.body.textContent, "");
});

test("an inbox ticket keeps Snooze and Remove notification in their own row", () => {
  const page = draw(setup().PhoneTicketInboxActions);
  assert.deepEqual([...page.querySelectorAll("button")].map((button) => button.textContent), ["Snooze", "Remove notification"]);
});

test("Ask AI opens the chat and New task opens the new task window", (t) => {
  const { Actions, pressed } = setup();
  const dom = new JSDOM('<div id="root"></div>');
  const before = { window: global.window, document: global.document };
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  t.after(() => Object.assign(global, before));
  const root = require("react-dom/client").createRoot(dom.window.document.getElementById("root"));
  React.act(() => root.render(React.createElement(Actions)));
  for (const name of ["Ask AI", "New task"]) React.act(() => dom.window.document.querySelector(`[aria-label="${name}"]`).click());
  React.act(() => root.unmount());
  assert.deepEqual(pressed, ["chat", { show: true }]);
});
