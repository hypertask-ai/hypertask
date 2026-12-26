const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const { shouldShowMobileBoardControls } = loadModule("src/lib/boardStartup/mobileControls.ts");
const starting = { projectRoute: true, boardUsable: false, recoveryTimedOut: false };

test("the phone buttons are there from the first picture when the server drew the board", () => {
  assert.equal(shouldShowMobileBoardControls({ ...starting, drawnByServer: true }), true);
  assert.equal(shouldShowMobileBoardControls(starting), false, "a board the browser still has to draw keeps waiting");
});

function firstPicture(...drawnByServer) {
  const atoms = ["ArchivedTaskIndexAtom", "globalNotificationFocusAtom", "InboxTaskIndexAtom", "SearchTaskIndexAtom", "showTrialModalAtom"];
  const useGlobalPathCheck = loadModule("src/hooks/General/useGlobalPathCheck.ts", {
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ closeAIChatInterface() {} }) },
    "@/store": Object.fromEntries(atoms.map((name) => [name, name])),
    "@/lib/state": { useRecoilState: () => [null, () => {}] },
    "next/navigation": { usePathname: () => "/project" },
  }).default;
  const Bar = () => (useGlobalPathCheck({ id: 985 }, ...drawnByServer).allowShowSettings ? "shortcut bar" : "nothing");
  return renderToString(React.createElement(Bar));
}

test("the desktop shortcut bar is part of the first picture when the server drew the page", () => {
  assert.equal(firstPicture(true), "shortcut bar");
  assert.equal(firstPicture(), "nothing", "other pages decide once their address is checked");
});
