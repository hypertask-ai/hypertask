const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = () => {};
const mobile = React.createContext(false);
const marker = (name) => () => React.createElement("i", { "data-part": name });

const row = ({ children }) => React.createElement("section", null, children);
const components = {
  AssigneeCard: ({ user }) => React.createElement("span", { "data-assignee": user.displayName }),
  ClickableSpan: ({ title }) => React.createElement("span", null, title),
  LocalRightSideInfo: ({ title }) => React.createElement("label", { "data-row-title": title }, title),
  QuietAddLink: ({ label }) => React.createElement("button", null, label),
  TaskInfoColumnContainer: ({ children }) => React.createElement("aside", null, children),
  TaskInfoLabel: ({ children }) => React.createElement("label", { "data-property-label": true }, children),
  TaskInfoRow: row,
  TaskInfoValue: ({ children }) => React.createElement("div", null, children),
};

const stubs = {
  "@/hooks/useFlag": { useFlag: () => false },
  "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => ({ cachedLayout: true, serverTaskSeed: { updatedAt: "2026-01-01T00:00:00.000Z" } }) },
  "@/lib/contexts/mobileContext": { MobileViewContext: mobile },
  "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") },
  "@/utils": { taskBaseUri: "/detail/" },
  "@/lib/api/typedClient": { getTaskCycle: noop },
  "@/lib/httpClient": {},
  "react-hot-toast": { default: {} },
  "@tanstack/react-query": { useQueryClient: () => ({}) },
  "@/lib/state": { useRecoilState: () => [{}, noop] },
  "@/components/PageComponents/TaskDetail/MainPageComponents": components,
  "@/hooks/General/useCopyURL": { default: () => ({ copyTicketNumber: noop }) },
  "@/hooks/General/useProjectQuery": { useProjectQuery: () => ({ goToProjectShortcut: noop }) },
  "@/hooks/MultiPages/useGetMembersForAssignees": { useGetAllMembersForAssign: () => ({ data: { owner: null, members: [] } }) },
  "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
  "@/components/Common/Tooltip": { default: () => null },
  "@/components/Modals/TaskPriority/PriorityLabelComponent": { default: marker("priority") },
  "@/components/Modals/CreateLabel/TaskLabelComponent": { default: marker("tag") },
  "../PhoneTicket/PhoneTicketFields": { default: () => null },
  "../TopRow/SubtaskLink": { default: () => null },
  "./RelatedTaskLabel": { default: marker("related") },
  "lucide-react": Object.fromEntries(["ArrowRight", "CornerLeftUp", "GitMerge", "GitPullRequest", "TriangleAlert"].map((name) => [name, () => null])),
  "@/components/Labels/DueDateLabel": { default: ({ dueDate }) => React.createElement("time", null, String(dueDate)) },
  "@/lib/constants/constants": { EstimateConstants: [{ estimate_index: 3, estimate_full_value: "Medium" }] },
  "@/lib/configs/taskDetail.config": { default: {} },
  "./TaskTime": { default: () => null, useTimerNow: () => 0 },
  "@/lib/staleness": { daysSince: () => 0, stalenessLevel: () => "none" },
  "@/store": { showCommandsAtom: {} },
  "@/models/enums": { CommandMode: {} },
  "@/lib/recurrence": { RECURRENCE_LABELS: {} },
  "@/components/Modals/CyclePicker": { default: () => null },
  "@/lib/waitingOn": { formatWaitingOnAge: () => null, WAITING_ON_OVERDUE_MS: 1000 },
  "@/lib/pullRequests/githubPullRequests": { derivePullRequestDisplayState: () => "merged" },
  "@/components/PageComponents/TaskDetail/pullRequestBadge": { pullRequestBadgeByState: {} },
  "@prisma/client": { CustomFieldType: {} },
  "next/dynamic": { default: () => () => null },
};

const panel = loadModule("src/components/PageComponents/TaskDetail/TaskInfoColumn/TaskInfo.tsx", stubs).default;

const task = {
  id: 42,
  projectId: 15,
  ticketNumber: "HTPR-42",
  uniqueIndex: 42,
  title: "Order ticket",
  section: "Bugs",
  sectionId: 1,
  dueDate: "2026-12-01",
  priority: { priority_index: 2 },
  assignees: [
    { id: 1, userId: 7, user: { id: 7, displayName: "Ana" } },
    { id: 2, agentId: "agent-1", agent: { id: "agent-1", displayName: "Bot" } },
  ],
  project: { id: 15, title: "Board" },
  pullRequests: [],
  relatedFromTasks: [],
  relatedToTasks: [],
};

const props = {
  currentTask: task,
  _parsedTask: task,
  slugs: ["project-15", "42"],
  showAssignModal: false,
  toggleModal: noop,
  followers: [],
  sectionsForProjectTQ: [],
  labelsFromTQ: [{ label: { value: "Growth" } }],
  estimate_: { estimate_index: 3 },
  priority_: { priority_index: 2 },
  removeRelationHandler: noop,
  toggleDueDate: noop,
  toggleEstimateModal: noop,
  toggleLabelModal: noop,
  toggleMoveModal: noop,
  toggleMoveToBoardModal: noop,
  togglePriorityModal: noop,
  dynamicTopValue: 0,
  moveTaskToNextColumn: noop,
  updateWaitingOn: noop,
  updateCycle: noop,
};

const render = (isMobile) =>
  renderToStaticMarkup(
    React.createElement(
      mobile.Provider,
      { value: isMobile },
      React.createElement(panel, props),
    ),
  );

const labels = (html) =>
  [...html.matchAll(/data-(?:property-label|row-title)(?:="[^"]*")?[^>]*>([^<]+)/g)]
    .map((match) => match[1].trim());

for (const [viewport, isMobile] of [["desktop", false], ["phone", true]]) {
  test(`${viewport} property list starts with Assignees then Agents and keeps the rest in order`, () => {
    const order = labels(render(isMobile));
    assert.equal(order[0], "Assignees");
    assert.equal(order[1], "Agents");
    assert.deepEqual(order, [
      "Assignees",
      "Agents",
      "ID",
      "Status",
      "Project",
      "Due date",
      "Priority",
      "Task size",
      "Tags",
    ]);
  });
}
