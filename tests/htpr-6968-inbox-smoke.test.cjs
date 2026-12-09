const test = require("node:test");
const assert = require("node:assert/strict");
const { expect } = require("@playwright/test");
const { loadModule } = require("./helpers/loadModule.cjs");

function inboxCheck() {
  const checks = new Map();
  const register = (name, ...args) => checks.set(name, args.at(-1));
  register.afterEach = () => {};
  register.describe = () => {};
  register.skip = condition => assert.equal(condition, false);
  loadModule("e2e/smoke/prod.spec.ts", {
    "@playwright/test": { test: register, expect },
    "./lib/appReady": { test: register, expect },
  }, { cache: new Map() });
  assert.ok(checks.has("inbox loads"));
  return checks.get("inbox loads");
}

class Locator {
  _apiName = "Locator";
  first() { return this; }
  async innerText() { return "Inbox notifications have loaded successfully."; }
  async allInnerTexts() { return ["Inbox"]; }
  async _expect(expression) {
    assert.ok(["to.have.count", "to.be.attached"].includes(expression));
    return { matches: true, received: expression === "to.have.count" ? 0 : undefined };
  }
}
class Page {
  constructor(settledTitle) {
    this._apiName = "Page";
    this.currentTitle = "";
    this.settledTitle = settledTitle;
    this.titleChecks = [];
  }
  on() {}
  async goto() { return { status: () => 200, headers: () => ({}) }; }
  url() { return "http://inbox-smoke.invalid/inbox?realtime=on"; }
  locator() { return new Locator(); }
  async title() { return this.currentTitle; }
  mainFrame() { return this; }
  async _expect(expression, options) {
    assert.equal(expression, "to.have.title");
    assert.equal(options.timeout, 15_000, "metadata readiness must have a bounded deadline");
    assert.equal(options.isNot, false);
    assert.equal(options.expectedText[0].regexSource, "^Inbox");
    this.titleChecks.push(expression);
    await Promise.resolve();
    this.currentTitle = this.settledTitle;
    const matches = new RegExp(options.expectedText[0].regexSource).test(this.currentTitle);
    return { matches, received: { value: this.currentTitle }, timedOut: !matches, log: [] };
  }
}

test("inbox smoke waits for metadata after the content-ready marker", async () => {
  const page = new Page("Inbox");
  assert.equal(await page.title(), "", "the initial title must expose the readiness race");
  await inboxCheck()({ page }, {});
  assert.equal(await page.title(), "Inbox");
  assert.deepEqual(page.titleChecks, ["to.have.title"]);
});

for (const title of ["", "Wrong route"]) {
  test(`inbox smoke still rejects a persistent ${title ? "wrong" : "missing"} title`, async () => {
    const page = new Page(title);
    await assert.rejects(() => inboxCheck()({ page }, {}), /toHaveTitle/);
    assert.deepEqual(page.titleChecks, ["to.have.title"]);
  });
}
