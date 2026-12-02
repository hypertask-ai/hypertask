const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-9697-profile-account-switcher";
const definition = loadModule("src/lib/flags/definitions/htpr-9697-profile-account-switcher.ts");
const switcherAtom = { key: "showAccountSwitcher" };
const guestLoginAtom = { key: "showGuestLogin" };
const calendarAtom = { key: "calendarBoardsSidebarOpen" };

function renderTopBar(flagOn) {
  const calls = { switcher: [], settings: [], other: [] };
  const TopBar = loadModule("src/components/Global/MobileTopBarActions.tsx", {
    "lucide-react": { Command: () => null, SlidersHorizontal: () => null },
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
    "@/components/Modals/Settings/settingsNavigation": {
      useSettingsNavigation: () => ({ openSettings: (tab) => calls.settings.push(tab) }),
    },
    "@/lib/configs/general.config": { MOBILE_TARGET: "target" },
    "@/components/Common/UserAvatar": { default: () => null },
    "@/hooks/useFlag": { useFlag: (key) => key === FLAG && flagOn },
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

test("the ticket flag ships to everyone under its ticket key", () => {
  assert.equal(definition.HTPR_9697_PROFILE_ACCOUNT_SWITCHER_FLAG, FLAG);
  assert.equal(definition.default.key, FLAG);
  assert.equal(definition.default.defaultMode, "EVERYONE");
});

test("with the flag on, tapping the profile picture opens the account switcher", () => {
  const { tree, calls } = renderTopBar(true);
  const button = profileButton(tree);
  assert.equal(button.props["aria-label"], "Switch account");
  button.props.onClick();
  assert.deepEqual(calls.switcher, [true]);
  assert.deepEqual(calls.settings, []);
});

test("with the flag off, tapping the profile picture still opens Settings", () => {
  const { tree, calls } = renderTopBar(false);
  const button = profileButton(tree);
  assert.equal(button.props["aria-label"], "Settings");
  button.props.onClick();
  assert.deepEqual(calls.settings, ["general"]);
  assert.deepEqual(calls.switcher, []);
});

test("Commands stays beside the profile picture as the route to Settings", () => {
  const { tree } = renderTopBar(true);
  const labels = buttons(tree).map((element) => element.props["aria-label"]);
  assert.deepEqual(labels, ["Commands", "Switch account"]);
});
