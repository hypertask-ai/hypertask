const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const icon = () => null;
const button = (name) => ({ __esModule: true, default: () => React.createElement("button", { "aria-label": name }) });
const FOLDER = "src/components/PageComponents/TaskDetail/PhoneTicket";

function browser(t) {
  const dom = new JSDOM('<div id="root"></div><div id="title"></div><div id="actions"></div>');
  const before = { window: global.window, document: global.document, IntersectionObserver: global.IntersectionObserver };
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const root = require("react-dom/client").createRoot(dom.window.document.getElementById("root"));
  t.after(() => {
    React.act(() => root.unmount());
    Object.assign(global, before);
  });
  return { document: dom.window.document, show: (element) => React.act(() => root.render(element)) };
}

function setup(inInbox) {
  const pressed = [];
  const Actions = loadModule(`${FOLDER}/PhoneTicketActions.tsx`, {
    react: React,
    "lucide-react": { Plus: icon },
    "@/lib/state": { useSetRecoilState: () => (value) => pressed.push(value) },
    "@/store": {},
    "@/lib/IconsLocal": { ArchiveNotificationIcon: icon },
    "@/components/Common/IconoirIcons": { IconoirChat: icon },
    "@/components/Common/CommandDoorButton": { __esModule: true, default: ({ onClick }) => React.createElement("button", { "aria-label": "Commands", onClick }) },
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ openAIChatInterface: () => pressed.push("chat") }) },
    "@/hooks/RecoilRoot/useHypertasksRecoilStates": { __esModule: true, default: () => ({ toggleShowCommands: () => pressed.push("commands") }) },
    "@/hooks/Task Detail/useArchiveAndNavigate": { __esModule: true, default: () => ({ markAsDone() {}, navigateToNextTask: (...values) => pressed.push(values) }) },
    "../TaskOptions/MarkTaskAsDone": button("Archive task"),
    "../TaskOptions/RemindMeTaskDetail": button("Snooze"),
    "../TaskOptions/ShareTaskButton": button("Share task"),
  }).default;
  const page = new JSDOM(renderToString(React.createElement(Actions, { inInbox }))).window.document;
  const names = [...page.querySelectorAll("button")].map((element) => element.getAttribute("aria-label"));
  return { Actions, names, pressed };
}

test("every phone ticket has all its buttons in one row, with the two inbox buttons only on an inbox ticket", () => {
  assert.deepEqual(setup(false).names, ["Ask AI", "Commands", "New task", "Share task", "Archive task"]);
  assert.deepEqual(setup(true).names, ["Ask AI", "Commands", "New task", "Snooze", "Remove notification", "Share task", "Archive task"]);
});

test("each button in the row does its own job", (t) => {
  const { Actions, pressed } = setup(true);
  const { document, show } = browser(t);
  show(React.createElement(Actions, { inInbox: true }));
  for (const name of ["Ask AI", "Commands", "New task", "Remove notification"]) React.act(() => document.querySelector(`[aria-label="${name}"]`).click());
  assert.deepEqual(pressed, ["chat", "commands", { show: true }, [true, true]]);
});

function bar(t, flagOn) {
  const { document, show } = browser(t);
  let titleSeen;
  global.IntersectionObserver = class {
    constructor(callback) { titleSeen = (isIntersecting) => React.act(() => callback([{ isIntersecting }])); }
    observe() {}
    disconnect() {}
  };
  const heading = document.createElement("div");
  heading.dataset.titleContainer = "task-detail";
  document.body.append(heading);
  const slot = { title: document.getElementById("title"), actions: document.getElementById("actions") };
  const Bar = loadModule(`${FOLDER}/PhoneTicketBar.tsx`, {
    react: React,
    "@/lib/state": { useRecoilValue: () => slot, useSetRecoilState: () => () => {} },
    "@/store": {},
    "@/hooks/useFlag": { useFlag: () => flagOn },
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => ({ currentTask: { title: "Fix the door", ticketNumber: "abc-1" }, onGoback() {} }) },
  }).default;
  show(React.createElement(Bar, null, "Share"));
  return { slot, titleSeen };
}

test("the phone bar shows no ticket code, and the title only after it has scrolled away", (t) => {
  const { slot, titleSeen } = bar(t, true);
  assert.deepEqual([slot.title.textContent, slot.actions.textContent], ["", ""]);
  titleSeen(false);
  assert.equal(slot.title.textContent, "Fix the door");
  titleSeen(true);
  assert.equal(slot.title.textContent, "");
});

test("without the flag the phone bar keeps the ticket code and its buttons", (t) => {
  const { slot } = bar(t, false);
  assert.deepEqual([slot.title.textContent, slot.actions.textContent], ["ABC-1", "Share"]);
});

test("the bigger text applies to the whole phone ticket page, and nowhere else", () => {
  const marked = (flagOn, belowPhoneBar) => {
    const Page = loadModule("src/components/PageComponents/TaskDetail/TaskDetailMainContainer.tsx", {
      react: React,
      "@/hooks/useFlag": { useFlag: () => flagOn },
      "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(true) },
    }).default;
    const page = new JSDOM(renderToString(React.createElement(Page, { belowPhoneBar }, "Ticket"))).window.document;
    return page.querySelector("[data-phone-ticket-text]")?.textContent ?? null;
  };
  assert.equal(marked(true, true), "Ticket");
  assert.equal(marked(false, true), null);
  assert.equal(marked(true, false), null);
});
