const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { loadModule } = require("./helpers/loadModule.cjs");

const switcherAtom = { key: "showAccountSwitcher" };
const guestLoginAtom = { key: "showGuestLogin" };
const calendarAtom = { key: "calendarBoardsSidebarOpen" };

const CommandDoorButton = ({ ariaLabel }) => React.createElement("button", { "aria-label": ariaLabel });

function renderTopBar() {
  const calls = { switcher: [], other: [] };
  const TopBar = loadModule("src/components/Global/MobileTopBarActions.tsx", {
    "lucide-react": { SlidersHorizontal: () => null },
    "@/lib/state": {
      useSetRecoilState: (atom) => (value) =>
        (atom === switcherAtom ? calls.switcher : calls.other).push(value),
    },
    "@/store": {
      calendarBoardsSidebarOpenAtom: calendarAtom,
      showAccountSwitcherAtom: switcherAtom,
      showGuestLoginAtom: guestLoginAtom,
    },
    "@/hooks/RecoilRoot/useHypertasksRecoilStates": { default: () => ({ toggleShowCommands: () => {} }) },
    "@/lib/configs/general.config": { MOBILE_TARGET: "target" },
    "@/components/Common/UserAvatar": { default: () => null },
    "@/components/Common/CommandDoorButton": { default: CommandDoorButton },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/demo/guest": { isGuestUser: () => false },
  }).default;
  const tree = TopBar({
    currentUser: { displayName: "Valentin", email: "valentin@example.com", photoURL: null },
    onCalendar: false,
  });
  return { tree, calls };
}

function buttons(node, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) buttons(child, found);
  } else if (node && typeof node === "object" && node.props) {
    if (node.type === CommandDoorButton) return buttons(CommandDoorButton(node.props), found);
    if (node.type === "button") found.push(node);
    buttons(node.props.children, found);
  }
  return found;
}

function profileButton(tree) {
  const button = buttons(tree).find((element) => element.props["aria-label"] !== "Commands");
  assert.ok(button, "profile button rendered");
  return button;
}

test("tapping the profile picture opens the account switcher", () => {
  const { tree, calls } = renderTopBar();
  const button = profileButton(tree);
  assert.equal(button.props["aria-label"], "Switch account");
  button.props.onClick();
  assert.deepEqual(calls.switcher, [true]);
});

test("Commands stays beside the profile picture as the route to Settings", () => {
  const { tree } = renderTopBar();
  const labels = buttons(tree).map((element) => element.props["aria-label"]);
  assert.deepEqual(labels, ["Commands", "Switch account"]);
});
