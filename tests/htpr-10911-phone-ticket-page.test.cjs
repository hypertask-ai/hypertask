const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const FOLDER = "src/components/PageComponents/TaskDetail/PhoneTicket";
const { EMPTY_TICKET_SUMMARY } = loadModule("src/lib/taskDetail/emptySummary.ts");
const icon = () => null;
const draw = (element) => new JSDOM(renderToString(element)).window.document;
const names = (page) => [...page.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent);
const ticket = { id: 42, section: "Doing", project: { title: "QA Sandbox" } };

function drawFields(task) {
  const Fields = loadModule(`${FOLDER}/PhoneTicketFields.tsx`, {
    react: React,
    "lucide-react": { ChevronDown: icon },
    "@/lib/constants": { __esModule: true, default: { PriorityConstants: [{ priority_index: 2, Priority_Value: "High" }] } },
    "@/components/Modals/Sheets/SummarySheet": { TaskSummaryMobile: ({ trigger }) => React.createElement("button", null, trigger) },
  }).default;
  return draw(React.createElement(Fields, { task, priorityIndex: 2 }, React.createElement("p", { id: "every-field" })));
}

function drawActions(inInbox) {
  const Actions = loadModule(`${FOLDER}/PhoneTicketActions.tsx`, {
    react: React,
    "lucide-react": { Plus: icon, Sparkles: icon },
    "@/lib/state": { useSetRecoilState: () => () => {} },
    "@/store": {},
    "@/lib/IconsLocal": { ArchiveNotificationIcon: icon },
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ openAIChatInterface() {} }) },
    "@/hooks/Task Detail/useArchiveAndNavigate": { __esModule: true, default: () => ({ navigateToNextTask() {} }) },
    "../TaskOptions/RemindMeTaskDetail": { __esModule: true, default: ({ children }) => React.createElement("button", null, children) },
  }).default;
  return draw(React.createElement(Actions, { inInbox }));
}

test("a phone ticket shows status, board and priority, and keeps the other fields one tap away", () => {
  const page = drawFields(ticket);
  assert.deepEqual(names(page), ["Status: Doing", "Board: QA Sandbox", "Priority: High", "All details"]);
  assert.equal(page.querySelector("#every-field"), null);
});

test("a summary with nothing to say takes no place, a real one can be opened", () => {
  assert.ok(!names(drawFields({ ...ticket, Task_Summary: [{ content: EMPTY_TICKET_SUMMARY }] })).includes("Summary"));
  assert.ok(names(drawFields({ ...ticket, Task_Summary: [{ content: "What this is" }] })).includes("Summary"));
});

test("the page knows the exact text the server writes for an empty summary", () => {
  const server = fs.readFileSync(path.join(root, "src/app/api/ai/_lib/taskSummaries.ts"), "utf8");
  assert.ok(server.includes(JSON.stringify(EMPTY_TICKET_SUMMARY)));
});

test("Ask AI and New task stay on every phone ticket, beside Snooze on an inbox ticket", () => {
  assert.deepEqual(names(drawActions(false)), ["Ask AI", "New task"]);
  assert.deepEqual(names(drawActions(true)), ["Snooze", "Remove notification", "Ask AI", "New task"]);
});
