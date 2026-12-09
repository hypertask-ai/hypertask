const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const sass = require("sass");
const { chromium } = require("@playwright/test");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const { mobileSearchPickerStyle, mobileSearchPickerBounds, watchMobileDockHeight } = loadModule("src/lib/search/mobile.ts");

const css = sass.compile(path.join(root, "src/styles/globals.scss"), {
  loadPaths: [path.join(root, "src/styles"), path.join(root, "node_modules")],
  silenceDeprecations: ["import"],
}).css;

const rows = Array.from({ length: 40 }, (_, index) => `<li style="height: 44px">Row ${index}</li>`).join("");
const page = `<!doctype html><html style="--mobile-dock-h: 64px"><head><style>${css}
body { margin: 0; }
#workspace { height: 100vh; overflow: auto; box-sizing: border-box; padding-top: var(--mobile-top-bar-h, 0px); padding-bottom: var(--mobile-dock-h); }
#search { min-height: 100vh; padding: 36px 0; box-sizing: border-box; }
#dock { position: fixed; left: 0; right: 0; bottom: 0; height: 64px; }
</style></head><body>
<div id="workspace" class="mobile-tab-bar-content"><div id="search" class="search-autocomplete"><ul id="list">${rows}</ul></div></div>
<nav id="dock"></nav>
</body></html>`;

const browserMissing = !fs.existsSync(chromium.executablePath()) && "Playwright browser not installed";

async function searchLayout(viewport) {
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage({ viewport });
    await tab.setContent(page);
    return await tab.evaluate(() => {
      const search = document.getElementById("search");
      search.scrollTop = search.scrollHeight;
      const last = document.querySelector("#list li:last-child").getBoundingClientRect();
      const style = getComputedStyle(search);
      return {
        searchBottom: search.getBoundingClientRect().bottom,
        lastRowBottom: last.bottom,
        dockTop: document.getElementById("dock").getBoundingClientRect().top,
        scrollsItself: search.scrollHeight > search.clientHeight && style.overflowY === "auto",
        overscroll: style.overscrollBehaviorY,
      };
    });
  } finally {
    await browser.close();
  }
}

test("on a 390x844 phone the Search page ends at the top of the bottom navigation bar and keeps its own scroll", { skip: browserMissing }, async () => {
  const layout = await searchLayout({ width: 390, height: 844 });
  assert.ok(layout.searchBottom <= layout.dockTop, JSON.stringify(layout));
  assert.ok(layout.lastRowBottom <= layout.dockTop, JSON.stringify(layout));
  assert.equal(layout.scrollsItself, true);
  assert.equal(layout.overscroll, "contain");
});

test("on desktop the Search page keeps its full-height layout", { skip: browserMissing }, async () => {
  const layout = await searchLayout({ width: 1280, height: 800 });
  assert.equal(layout.scrollsItself, false);
  assert.ok(layout.searchBottom > layout.dockTop, JSON.stringify(layout));
});

test("the phone Search picker keeps its scroll from leaking to the page behind", () => {
  const bounds = { ...mobileSearchPickerBounds(0, 844, 120, 779), left: 16, width: 358 };
  assert.deepEqual(mobileSearchPickerStyle(bounds), {
    position: "fixed",
    top: 136,
    left: 16,
    width: 358,
    height: 599,
    marginTop: 0,
    overflowY: "auto",
    overflowX: "hidden",
    overscrollBehavior: "contain",
    zIndex: 301,
  });
  assert.ok(bounds.summaryTop + 44 <= 779);
});

test("the phone Search picker re-measures when the bottom navigation bar appears or changes height", () => {
  const observers = [];
  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  const values = new Map();
  const documentRoot = {
    ownerDocument: { defaultView: { MutationObserver: FakeMutationObserver } },
    style: { getPropertyValue: (name) => values.get(name) ?? "" },
  };
  let measured = 0;
  const stop = watchMobileDockHeight(documentRoot, () => { measured += 1; });
  const [observer] = observers;
  assert.equal(observer.target, documentRoot);
  assert.deepEqual(observer.options, { attributes: true, attributeFilter: ["style"] });

  observer.callback([]);
  assert.equal(measured, 0);
  values.set("--mobile-dock-h", "99px");
  observer.callback([]);
  assert.equal(measured, 1);
  observer.callback([]);
  assert.equal(measured, 1);
  values.set("--mobile-dock-h", "64px");
  observer.callback([]);
  assert.equal(measured, 2);

  stop();
  assert.equal(observer.disconnected, true);
});
