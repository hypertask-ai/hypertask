const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const load = (file, mocks = {}) => loadModule(file, mocks);

const directory = "src/components/PageComponents/TaskDetail/TaskOptions/";
const noop = () => {};
const jsx = (type, props) => ({ type, props: props ?? {} });

function header({ mobile = false, notifications = 1, status = "Normal" } = {}) {
  const mocks = {
    "react": {
      useContext: () => mobile,
      useState: (value) => [value, noop],
      useRef: (value) => ({ current: value }),
      useEffect: noop,
    },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "lucide-react": { Archive: "Archive", CircleCheck: "CircleCheck", Clock: "Clock" },
    "next/navigation": { useSearchParams: () => new URLSearchParams() },
    "@/components/Common/Tooltip": "Tooltip",
    "@/components/Common/CommandDoorButton": "CommandDoor",
    "@/lib/contexts/TaskDetail/TaskProvider": {
      useTaskContext: () => ({ currentTask: { status, _count: { notifications } }, setShowRemindMeModal: noop }),
    },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/contexts/mobileContext": { MobileViewContext: "mobile" },
    "@/lib/configs/general.config": { TOUCH_HALO: "touch-halo" },
    "@/lib/taskDetailArchiveControl": load("src/lib/taskDetailArchiveControl.ts"),
    "@/lib/taskDetailArchiveActions": load("src/lib/taskDetailArchiveActions.ts"),
    "@/lib/constants": { gThenKeyDelay: 500 },
    "@/utils/helperFunctions/helperFunctions": { returnIfModalOrInputActive: () => false },
    "@/lib/state": { useRecoilState: () => [null, noop] },
    "@/store": { showCommandsAtom: "commands" },
    "@/models/enums": { CommandMode: { Command: "Command" } },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/hooks/Task Detail/useArchiveAndNavigate": () => ({ markAsDone: noop, navigateToNextTask: noop }),
    "../PhoneTicket/PhoneTicketBar": "PhoneTicketBar",
    "./ShareTaskButton": "Share",
  };
  const components = {};
  for (const name of ["ArchiveTaskNotifications", "MarkTaskAsDone", "RemindMeTaskDetail", "HTCButton"]) {
    const component = load(`${directory}${name}.tsx`, mocks).default;
    components[name] = component;
    mocks[`./${name}`] = component;
  }
  components.TaskOptions = load(`${directory}TaskOptions.tsx`, mocks).default;
  return components;
}

function elements(node) {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  if (typeof node.type === "function") return elements(node.type(node.props));
  return [node, ...elements(node.props.children)];
}

function icon(nodes, type) {
  const matches = nodes.filter((node) => node.type === type);
  assert.equal(matches.length, 1, `Expected one ${type}`);
  return matches[0].props;
}

for (const mobile of [false, true]) {
  test(`shared 20px header icons sit beside the command door (${mobile ? "phone" : "desktop"})`, () => {
    const components = header({ mobile });
    const nodes = elements([
      components.ArchiveTaskNotifications({ selected: true, navigateToNextTask: noop }),
      components.MarkTaskAsDone({ markAsDone: noop }),
      components.RemindMeTaskDetail({ isHeader: true, navigateToNextTask: noop }),
      components.HTCButton({}),
    ]);
    for (const type of ["Archive", "CircleCheck", "Clock"]) {
      const props = icon(nodes, type);
      assert.equal(props.size, 20);
      assert.equal(props.strokeWidth, 1.75);
      assert.match(props.className, /\bkeep-stroke\b/);
      assert.doesNotMatch(props.className, /\b[hw]-\[/);
    }
    assert.equal(icon(nodes, "Clock").className, "keep-stroke task-option-icon text-[#696b6e] hover:text-[#95999e]");
    assert.equal(icon(nodes, "CommandDoor").variant, "bar");
  });

  test(`the desktop header wires all four controls`, () => {
    const { TaskOptions } = header();
    const nodes = elements(TaskOptions());
    assert.equal(icon(nodes, "Archive").size, 20);
    assert.equal(icon(nodes, "CircleCheck").size, 20);
    assert.equal(icon(nodes, "Clock").size, 20);
    assert.equal(icon(nodes, "CommandDoor").ariaLabel, "Task commands");
    assert.equal(nodes.filter((node) => node.type === "Share").length, 1);
  });

  test(`the phone header preserves its existing controls`, () => {
    const { TaskOptions } = header({ mobile: true });
    const nodes = elements(TaskOptions());
    assert.equal(icon(nodes, "CircleCheck").size, 20);
    assert.equal(nodes.filter((node) => node.type === "Share").length, 1);
    assert.deepEqual(nodes.filter((node) => ["Archive", "Clock", "CommandDoor"].includes(node.type)), []);
  });
}

for (const mobile of [false, true]) {
  test(`non-header reminder keeps its size and kanban cards use the item command door (${mobile ? "phone" : "desktop"})`, () => {
    const { RemindMeTaskDetail, HTCButton } = header({ mobile });
    const reminder = icon(elements(RemindMeTaskDetail({ navigateToNextTask: noop, children: "Snooze" })), "Clock");
    assert.equal(reminder.size, 18);
    assert.equal(reminder.className, "h-[18px] w-[18px] task-option-icon text-[#696b6e] hover:text-[#95999e]");
    const command = icon(elements(HTCButton({ isKanban: true })), "CommandDoor");
    assert.equal(command.variant, "item");
    assert.equal(command.ariaLabel, "Card commands");
  });
}

test("no notification still means no remove-notification icon", () => {
  const { TaskOptions } = header({ notifications: 0 });
  const nodes = elements(TaskOptions());
  assert.equal(nodes.filter((node) => node.type === "Archive").length, 0);
  assert.equal(icon(nodes, "CircleCheck").size, 20);
});

test("archived tasks retain the archived indicator", () => {
  const { MarkTaskAsDone } = header({ status: "Archive" });
  const props = icon(elements(MarkTaskAsDone({ markAsDone: noop })), "CircleCheck");
  assert.equal(props.size, 20);
  assert.match(props.className, /\btask-archived-indicator\b/);
});
