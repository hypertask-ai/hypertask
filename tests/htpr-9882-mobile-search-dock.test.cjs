const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const globals = fs.readFileSync(path.join(root, "src/styles/globals.scss"), "utf8");
const mobileBlockStart = globals.indexOf("@media (max-width: 767px)");
const mobileBlock = globals.slice(mobileBlockStart, globals.indexOf("\n@media ", mobileBlockStart));

function mobileRule(selector) {
  const start = mobileBlock.indexOf(`${selector} {`);
  assert.ok(start !== -1, `${selector} has a phone rule`);
  return mobileBlock.slice(start, mobileBlock.indexOf("}", start) + 1);
}

const { mobileSearchPickerStyle, mobileSearchPickerBounds, watchMobileDockHeight } = loadModule("src/lib/search/mobile.ts");

test("the phone Search page ends at the top of the bottom navigation bar and keeps its own scroll", () => {
  const rule = mobileRule(".mobile-tab-bar-content .search-autocomplete");
  assert.match(rule, /min-height:\s*0;/);
  assert.match(rule, /height:\s*calc\(100svh - var\(--mobile-chrome-h\)\);/);
  assert.match(rule, /overflow-y:\s*auto;/);
  assert.match(rule, /overscroll-behavior-y:\s*contain;/);
  assert.match(globals, /--mobile-chrome-h:\s*calc\(\s*var\(--mobile-top-bar-h\) \+ var\(--mobile-dock-h, 64px\)\s*\)/);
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
