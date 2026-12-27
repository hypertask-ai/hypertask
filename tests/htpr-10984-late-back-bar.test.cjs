const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const bar = { default: () => React.createElement("header", null, "Back") };
const nav = { default: () => () => React.createElement("i", null, "not loaded yet") };
const html = (Part, props = {}) => renderToStaticMarkup(React.createElement(Part, props));

test("a ticket opened from a board draws its bar in the first render", async () => {
  const { default: Bar, loadMobileTopBar } = loadModule("src/components/Global/ReadyMobileTopBar.tsx", {
    react: React, "next/dynamic": nav, "./MobileTopBar": bar,
  });
  assert.equal(html(Bar), "<i>not loaded yet</i>");
  await loadMobileTopBar();
  assert.equal(html(Bar), "<header>Back</header>");
});

function boardChrome(path, flag) {
  const { default: Chrome } = loadModule("src/components/Global/FirstScreenMobileChrome.tsx", {
    react: React, "next/dynamic": nav,
    "next/navigation": { usePathname: () => path },
    "@/hooks/useFlag": { useFlag: () => flag },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => ({ scope: { route: "/project" } }) },
    "@/lib/state": { useRecoilValue: () => false },
    "@/store": {},
  });
  return html(Chrome, { currentUser: { id: 985 } });
}

test("the board gives up its bar only for the phone ticket page", () => {
  assert.equal(boardChrome("/detail/project-15/31", true), "");
  assert.notEqual(boardChrome("/project", true), "");
  assert.notEqual(boardChrome("/detail/project-15/31", false), "");
});
