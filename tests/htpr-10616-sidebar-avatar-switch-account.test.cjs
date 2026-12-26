const assert = require("node:assert/strict");
const test = require("node:test");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const FLAG = "htpr-10616-sidebar-account-avatar";
const LONG_EMAIL = "a.very.long.account.name.for.a.household@subdomain.example-company.com";
const ACCOUNTS = [
  { id: 1, sessionToken: "t1", name: "Ada", email: LONG_EMAIL, image: null },
  { id: 2, sessionToken: "t2", name: "Ben", email: "ben@example.com", image: null },
];
const noop = () => {};
const passThrough = (props) => React.createElement(React.Fragment, null, props.children);

async function openSwitcher(on = true) {
  const calls = { switched: [], opened: [], closed: 0 };
  const view = mount();
  Object.assign(window.HTMLElement.prototype, { attachEvent: noop, detachEvent: noop, scrollIntoView: noop });
  const load = loader({
    reactstrap: { Modal: passThrough, ModalBody: passThrough, ModalHeader: passThrough, ModalFooter: passThrough },
    "@/hooks/useFlag": { useFlag: (key) => key === FLAG && on },
    "@/hooks/MultiPages/useClickOutside": { default: noop },
    "@/lib/state": { useSetRecoilState: () => (value) => calls.opened.push(value.paletteTab) },
    "@/store": { showCommandsAtom: {} },
    "@/components/Modals/Settings/settingsNavigation": { useSettingsNavigation: () => ({ openSettings: () => calls.opened.push("settings") }) },
    "@/lib/auth/betterAuthClient": { authClient: {} },
    "@/lib/auth/accounts": {
      listAccounts: async () => ACCOUNTS, getActiveAccountId: () => 1, mergeCurrentAccount: (list) => list,
      switchAccount: async (token) => { calls.switched.push(token); return true; }, addAccount: () => calls.opened.push("add"),
    },
  });
  const Modal = load("src/components/Modals/commands/SwitchAccount/SwitchAccountModal.tsx").default;
  view.render(React.createElement(Modal, { closeHandler: () => { calls.closed += 1; } }));
  await React.act(async () => {});
  const press = (init) => React.act(async () => (view.container.querySelector("input") ?? document.body)
    .dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
  const click = (element) => React.act(async () => element.click());
  const rows = () => [...view.container.querySelectorAll("[data-common-modal-row]")];
  const confirmation = load("src/lib/keyboard/accountSwitchShortcut.ts").takeSwitchConfirmation;
  return { calls, view, press, click, rows, confirmation };
}

test("the new window shows full emails, chips, a neutral Active label and both actions", async () => {
  const { view, rows, calls, click } = await openSwitcher();
  try {
    assert.deepEqual(rows().map((row) => row.textContent), [
      `ADAda${LONG_EMAIL}ActiveCTRLSHIFT1`, "BEBenben@example.comCTRLSHIFT2", "Add account", "Settings\\",
    ]);
    assert.doesNotMatch(rows()[0].innerHTML, /truncate/);
    assert.doesNotMatch(view.container.innerHTML, /purple/);
    assert.deepEqual([...view.container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent), ["Switch account", "Search"]);
    await click(rows()[2]); await click(rows()[3]); await click(view.container.querySelectorAll('[role="tab"]')[1]);
    assert.deepEqual(calls.opened, ["add", "settings", "search"]); assert.equal(calls.closed, 2);
  } finally { view.close(); }
});

test("shortcuts work while the filter has focus and only keyboard switches are confirmed", async () => {
  for (const [act, confirmed] of [
    [({ press }) => press({ code: "Digit2", key: "@", ctrlKey: true, shiftKey: true }), "Switched to ben@example.com"],
    [async ({ press }) => { await press({ key: "ArrowDown" }); await press({ key: "Enter" }); }, "Switched to ben@example.com"],
    [({ click, rows }) => click(rows()[1]), null],
  ]) {
    const app = await openSwitcher();
    try {
      await act(app);
      assert.deepEqual(app.calls.switched, ["t2"]); assert.equal(app.confirmation(), confirmed); assert.equal(app.confirmation(), null);
    } finally { app.view.close(); }
  }
});

test("filtering matches emails and actions and keeps each account's own number", async () => {
  const { view, rows, press, calls } = await openSwitcher();
  try {
    const input = view.container.querySelector("input");
    const reactProps = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
    const type = (value) => React.act(async () => input[reactProps].onChange({ target: { value } }));
    await type("ben@"); assert.deepEqual(rows().map((row) => row.textContent), ["BEBenben@example.comCTRLSHIFT2"]);
    await type("sett"); await press({ key: "Enter" }); assert.deepEqual(calls.opened, ["settings"]);
    const outside = document.body.appendChild(document.createElement("input"));
    await React.act(async () => outside.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    outside.remove(); assert.deepEqual(calls.opened, ["settings"]);
    await press({ key: "k", ctrlKey: true }); assert.equal(calls.closed, 2);
  } finally { view.close(); }
});

test("flag off keeps the previous window and records no confirmation", async () => {
  const { view, press, calls, confirmation } = await openSwitcher(false);
  try {
    assert.equal(view.container.querySelector("input"), null); assert.match(view.container.innerHTML, /Press 1-9 to switch/);
    await press({ key: "2" }); assert.deepEqual(calls.switched, ["t2"]); assert.equal(confirmation(), null);
  } finally { view.close(); }
});

function renderRail({ on = true, wide = false, guest = false } = {}) {
  const opened = [];
  const view = mount();
  const Rail = loader({
    "next/link": { default: "a" },
    "next/navigation": { usePathname: () => "/inbox", useRouter: () => ({}) },
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({}) },
    "@/components/Common/Tooltip": { default: () => null },
    "./SearchFilterIcon": { default: () => null },
    "@/store": { appShellRailExpandedAtom: "expanded", showAccountSwitcherAtom: "switcher" },
    "@/lib/state": { useRecoilState: (atom) => [atom === "expanded" && wide, noop], useRecoilValue: () => null, useSetRecoilState: (atom) => (value) => opened.push([atom, value]) },
    "@/hooks/Homepage/useAppShellSurfaceShortcuts": { default: () => ({}), RAIL_TOGGLE_KEY: "0" },
    "@/hooks/MultiPages/Sidebar/useGetAnnouncements": { useGetAnnouncements: () => ({}) },
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({}) },
    "@/hooks/General/useLeftSidebarHidden": { useLeftSidebarHidden: () => ({ hidden: false }) },
    "@/lib/demo/isGuestClient": { isGuestCookieUser: () => guest },
    "@/components/Modals/Settings/settingsNavigation": { useSettingsNavigation: () => ({}) },
    "@/store/currentPageActions": {},
    "@/hooks/useFlag": { useFlag: (key) => key === FLAG && on },
    "@/hooks/Inbox/useGetNotifications": {},
  })("src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx").default;
  view.render(React.createElement(Rail, { variant: "global", currentUser: { id: 1, displayName: "Ada Owner", email: LONG_EMAIL } }));
  const find = (id) => view.container.querySelector(`[data-testid="app-shell-${id}"]`);
  return { view, opened, account: find("account"), settings: find("settings") };
}

for (const [name, options, text] of [
  ["collapsed rail shows only the avatar", {}, "AO"],
  ["expanded rail adds the account name", { wide: true }, "AOAda Owner"],
  ["flag off keeps the Settings gear", { on: false }, null],
  ["guests keep the Settings gear", { guest: true }, null],
]) test(name, () => {
  const { view, opened, account, settings } = renderRail(options);
  try {
    assert.equal(account?.textContent ?? null, text);
    assert.equal(settings === null, text !== null);
    React.act(() => account?.click());
    assert.deepEqual(opened, text ? [["switcher", true]] : []);
  } finally { view.close(); }
});
