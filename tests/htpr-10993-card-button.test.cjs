const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const empty = { default: () => null };
const cardFile = "src/components/PageComponents/Kanban/KanbanTaskComponents/KanbanTaskCard.tsx";

function drawn(file, exportName, props) {
  const buttons = [];
  const written = {};
  const lightning = { default: ({ ariaLabel, onClick }) => (buttons.push({ ariaLabel, onClick }), null) };
  const row = loadModule(file, {
    "@/models/enums": { CommandMode: { Command: "Command" } },
    "@/models/model": {},
    "@/store": { activeItemAtom: "active", inViewObjectAtom: "inView", showCommandsAtom: "commands", currentUserAtom: "user" },
    "@/lib/state": {
      useRecoilState: (atom) => [null, (value) => { written[atom] = value; }],
      useRecoilValue: () => null,
      useSetRecoilState: () => () => {},
    },
    "@/components/Common/CommandDoorButton": lightning,
    "./CommandDoorButton": lightning,
    "@/hooks/General/useCardParts": { useCardParts: () => ({ ticketNumber: true }) },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(true) },
    "@/lib/staleness": { taskStaleness: () => ({ level: "none" }) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getActiveStalenessFromProject: () => false },
    "@/utils/undoActions/helperFuncs": { cn: (...names) => names.filter(Boolean).join(" ") },
    "@/lib/agentStatus/cardStatus": { stackFaces: () => ({ users: [], agents: [] }), useCardAgentStatus: () => null },
    "@/lib/agentStatus/AgentStatusDot": empty,
    "@/components/Common/UserAvatar": empty,
    "@/components/Common/Calendar": { Calendar: () => null },
    "@/lib/contexts/Calendar/calendar.context": { useCalendarContext: () => ({}) },
    "@/lib/configs/ calendar.config": { calendarConfig: { constants: { day_names: [], month_names: [] } } },
    "@/utils/helperFunctions/calendar.functions": { getVisibleWeekDays: () => [] },
    "@/hooks/General/useGetUserDrafts": { useGetUserDrafts: () => ({ draftTaskIds: new Set() }) },
    "@/lib/assignees": { splitAssignees: () => ({ humanAssignees: [], agentAssignees: [] }) },
    "./CalendarSplitsRow": empty,
    "./CardSubTasks": empty,
    "./FlattenedParentTask": empty,
    "./TaskTagsRow": empty,
    "./SubtaskCount": empty,
    "./CommentAndAssignees": empty,
    "./TaskDraggableContainer": { default: ({ children }) => React.createElement("div", null, children) },
  })[exportName];
  renderToStaticMarkup(React.createElement(row, props));
  return { buttons, written };
}

const task = { id: 93, projectId: 15, sectionId: 4, uniqueIndex: 5, ticketNumber: "HTPR-5", title: "Fifth card" };

function tap({ buttons }) {
  assert.deepEqual(buttons.map(({ ariaLabel }) => ariaLabel), ["Card commands"]);
  buttons[0].onClick({ preventDefault() {}, stopPropagation() {} });
}

test("the lightning button on a phone task row opens the menu for that row's task", () => {
  const row = drawn("src/components/PageComponents/Calendar/MobileCalendar.tsx", "AgendaRow", {
    task, hasDraft: false, onOpen: () => assert.fail("the ticket opened instead of the menu"),
  });
  tap(row);
  assert.equal(row.written.active, 93);
  assert.equal(row.written.inView.taskId, 93);
  assert.equal(row.written.commands.show, true);
  assert.equal(row.written.commands.rowTask.taskId, 93);
  assert.equal(row.written.commands.rowTask.projectId, 15);
});

test("a board card still selects itself and opens the board menu", () => {
  const selected = [];
  const card = drawn(cardFile, "default", {
    task, assignedUsers: [], agentAssignees: [], updateActiveItemAndItemInView: ({ id }) => selected.push(id),
  });
  tap(card);
  assert.deepEqual(selected, [93]);
  assert.deepEqual(card.written.commands, { show: true, mode: "Command" });
});
