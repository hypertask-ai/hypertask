const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const test = require("node:test");

const fixturePath = path.join(__dirname, "compose-task-palette.test.cjs");
const fixtureSource = fs.readFileSync(fixturePath, "utf8");
const fixture = new Module(fixturePath, module);
fixture.filename = fixturePath;
fixture.paths = module.paths;
fixture._compile(`${fixtureSource.slice(0, fixtureSource.indexOf("\ntest("))}\nmodule.exports = { withPalette };`, fixturePath);
const { withPalette } = fixture.exports;

test("Enter starts a new paragraph and Ctrl+Enter creates the ticket once", async (t) => {
  await withPalette(t, { tab: "compose", url: "/project?id=7" }, async ({ input, type, press, requests }) => {
    await type("First paragraph");
    const enter = await press("Enter", { code: "Enter" }, input());
    assert.equal(enter.defaultPrevented, false, "plain Enter must reach the textarea so it starts a new line");
    assert.equal(requests.length, 0, "plain Enter must not create a ticket");
    await type("First paragraph\n\nSecond paragraph");
    const again = await press("Enter", { code: "Enter", shiftKey: true }, input());
    assert.equal(again.defaultPrevented, false, "Shift+Enter keeps starting a new line");
    assert.equal(requests.length, 0);
    await press("Enter", { code: "Enter", ctrlKey: true }, input());
    assert.equal(requests.length, 1, "Ctrl+Enter creates exactly one ticket");
    assert.equal(requests[0].body.text, "First paragraph\n\nSecond paragraph");
  });
});

test("Cmd+Enter sends on a Mac", async (t) => {
  await withPalette(t, { tab: "compose", url: "/project?id=7", apple: true }, async ({ input, type, press, requests }) => {
    await type("A Mac note");
    const enter = await press("Enter", { code: "Enter" }, input());
    assert.equal(enter.defaultPrevented, false);
    assert.equal(requests.length, 0);
    await press("Enter", { code: "Enter", metaKey: true }, input());
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.text, "A Mac note");
  });
});
