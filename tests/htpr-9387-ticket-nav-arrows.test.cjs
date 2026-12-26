const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = () => {};
const jsx = (type, props) => ({ type, props: props ?? {} });
const playlist = [
  { projectId: 339, uniqueIndex: 1815 },
  { projectId: 339, uniqueIndex: 1816 },
];

function render({ mobile = false, current = playlist[0] } = {}) {
  const calls = { previous: 0, next: 0 };
  const stubs = {
    react: {
      useContext: () => mobile,
      useState: (value) => [typeof value === "function" ? value() : value, noop],
      useEffect: noop,
      useRef: (value) => ({ current: value }),
      useMemo: (factory) => factory(),
    },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "lucide-react": { ChevronUp: "ChevronUp", ChevronDown: "ChevronDown" },
    "@/lib/contexts/TaskDetail/TaskProvider": {
      useTaskContext: () => ({
        currentTask: { id: 61010, projectId: 339, uniqueIndex: 1816, ticketNumber: "HTPR-9387", _count: { notifications: 0 }, status: "Normal" },
        currentItemInTasksPlaylist: current,
        cachedLayout: false,
      }),
    },
    "@/lib/contexts/mobileContext": { MobileViewContext: "mobile" },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/components/Common/Tooltip": { default: () => null },
    "@/lib/state": { useRecoilState: () => [playlist, noop] },
    "@/store": { tasksPlayListAtom: "tasksPlayList" },
    "@/lib/taskDetailSwipe": loadModule("src/lib/taskDetailSwipe.ts"),
    "@/lib/taskDetailArchiveActions": loadModule("src/lib/taskDetailArchiveActions.ts"),
    "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
    "@/hooks/General/useCopyURL": { default: () => ({ copyTicketNumber: noop }) },
    "@/hooks/Task Detail/useArchiveAndNavigate": () => ({
      markAsDone: noop,
      navigateToNextTask: () => { calls.next += 1; },
      navigateToPreviousTask: () => { calls.previous += 1; },
    }),
    "./TaskTitle": { default: () => null },
    "./TaskSummary": { default: () => null },
    "./SubtaskLink": { default: () => null },
    "./MobileTaskDueDate": { default: () => null },
    "@/components/Modals/Sheets/SummarySheet": { TaskSummaryMobile: () => null },
    "./MarkTaskAsDone": { default: () => null },
    "./ArchiveTaskNotifications": { default: () => null },
    "./RemindMeTaskDetail": { default: () => null },
    "./ShareTaskButton": { default: () => null },
    "../PhoneTicket/PhoneTicketBar": { default: () => null },
    "./HTCButton": { default: () => null },
  };
  const TaskDetailTitleContainer = loadModule("src/components/PageComponents/TaskDetail/TopRow/TaskDetailTitleContainer.tsx", stubs).default;
  return {
    calls,
    tree: TaskDetailTitleContainer({
      toggleDueDate: noop,
      clearDesktopNavigation: true,
    }),
  };
}

function find(node, predicate) {
  if (node == null || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, predicate);
      if (found) return found;
    }
    return undefined;
  }
  if (predicate(node)) return node;
  if (typeof node.type === "function") return find(node.type(node.props), predicate);
  return find(node.props?.children, predicate);
}

function navigationButtons(...args) {
  const { calls, tree } = render(...args);
  const header = find(tree, (node) => node.props?.["data-title-container"] === "task-detail");
  assert.ok(header, "the ticket detail header row renders");
  const actions = find(header, (node) => node.props?.["data-task-detail-primary-actions"] === "true");
  assert.ok(actions, "the ticket header renders its primary actions");
  const navigation = find(actions, (node) => node.props?.["data-task-detail-navigation"] === "true");
  assert.ok(navigation, "the previous and next ticket chevrons live inside the ticket header actions");
  const buttons = [];
  find(navigation, (node) => {
    if (node.type === "button") buttons.push(node);
    return false;
  });
  return { actions, navigation, buttons, calls };
}

test("the ticket header carries plain previous and next chevrons beside the other header actions", () => {
  const { navigation, buttons } = navigationButtons();
  assert.deepEqual(buttons.map((button) => button.props["aria-label"]), ["Previous ticket", "Next ticket"]);
  for (const button of buttons) {
    assert.match(button.props.className, /\bh-6\b/, "the chevron keeps a 24px tall hit target");
    assert.match(button.props.className, /\bw-6\b/, "the chevron keeps a 24px wide hit target");
    assert.equal(button.props.type, "button");
  }
  assert.doesNotMatch(navigation.props.className, /rounded-full|rounded-\[|bg-back-button|shadow-md/, "the round floating pill is gone");
});

test("clicking a header chevron navigates to the previous or next ticket", () => {
  const { calls, buttons } = navigationButtons();
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  assert.equal(calls.previous, 1);
  assert.equal(calls.next, 1);
});

test("the chevron hit target disables at the ends of the ticket playlist", () => {
  const first = navigationButtons({ current: playlist[0] }).buttons;
  assert.equal(first[0].props.disabled, true);
  assert.equal(first[1].props.disabled, false);
  const last = navigationButtons({ current: playlist[1] }).buttons;
  assert.equal(last[0].props.disabled, false);
  assert.equal(last[1].props.disabled, true);
});

test("the phone ticket header keeps its swipe navigation and adds no chevrons", () => {
  const { tree } = render({ mobile: true });
  const header = find(tree, (node) => node.props?.["data-title-container"] === "task-detail");
  assert.ok(header);
  assert.equal(find(header, (node) => node.props?.["data-task-detail-navigation"] === "true"), undefined);
});
