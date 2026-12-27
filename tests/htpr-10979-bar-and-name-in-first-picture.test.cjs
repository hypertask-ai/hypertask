const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function firstPicture(pathname) {
  const atoms = ["ArchivedTaskIndexAtom", "globalNotificationFocusAtom", "InboxTaskIndexAtom", "SearchTaskIndexAtom", "showTrialModalAtom"];
  const useGlobalPathCheck = loadModule("src/hooks/General/useGlobalPathCheck.ts", {
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ closeAIChatInterface() {} }) },
    "@/store": Object.fromEntries(atoms.map((name) => [name, name])),
    "@/lib/state": { useRecoilState: () => [null, () => {}] },
    "next/navigation": { usePathname: () => pathname },
  }).default;
  const Bar = () => (useGlobalPathCheck({ id: 985 }).allowShowSettings ? "shortcut bar" : "nothing");
  return renderToString(React.createElement(Bar));
}

test("a ticket opened from a link has the shortcut bar in its first picture", () => {
  assert.equal(firstPicture("/detail/project-15/7761"), "shortcut bar");
});

test("pages that never show the bar do not start with it", () => {
  for (const pathname of ["/login", "/settings", "/share/abc", null]) assert.equal(firstPicture(pathname), "nothing");
});

const { resolveWaitingOnUser } = loadModule("src/components/PageComponents/TaskDetail/TaskInfoColumn/taskInfoHelpers.ts");
const ada = { id: 7, displayName: "Ada", photoURL: null };
const nameOf = (...args) => resolveWaitingOnUser(...args)?.displayName;

test("the waiting-on name is known before the board's member list arrives", () => {
  assert.equal(nameOf(undefined, 7, ada), "Ada");
});

test("a newly picked person never shows under the name sent with the ticket", () => {
  assert.equal(nameOf(undefined, 8, ada), undefined);
  assert.equal(nameOf({ members: [{ user: { id: 8, displayName: "Grace" } }] }, 8, ada), "Grace");
  assert.equal(nameOf(undefined, null, null), undefined);
});
