const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { mobileSearchPickerStyle, mobileSearchPickerBounds, watchMobileDockHeight } = loadModule("src/lib/search/mobile.ts");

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
