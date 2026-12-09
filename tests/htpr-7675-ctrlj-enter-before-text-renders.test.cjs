const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const React = require("react");

const root = path.resolve(__dirname, "..");
const { withPalette } = require('./helpers/compose-task-palette-fixture.cjs');

async function withComposer(t, check) {
  await withPalette(t, { tab: "compose", url: "/project?id=7" }, async (palette) => {
    await palette.rerender();
    const typeKeysBeforeRender = (...keys) => React.act(async () => {
      const field = palette.input();
      const rendered = field[Object.keys(field).find((key) => key.startsWith("__reactProps$"))];
      for (const key of keys) {
        if (key === "Enter") rendered.onKeyDown({ key, shiftKey: false, ctrlKey: true, nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {} });
        else rendered.onChange({ target: { value: key } });
      }
    });
    await check({ ...palette, typeKeysBeforeRender });
  });
}

test("Enter pressed before the typed note renders creates the ticket once with that note", async (t) => {
  await withComposer(t, async ({ typeKeysBeforeRender, requests }) => {
    await typeKeysBeforeRender("Improve search", "Enter");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.text, "Improve search");
  });
});

test("two Enters before the note renders still send only once", async (t) => {
  await withComposer(t, async ({ typeKeysBeforeRender, requests }) => {
    await typeKeysBeforeRender("Improve search", "Enter", "Enter");
    assert.equal(requests.length, 1);
  });
});

test("typing after an early Enter cancels it until Enter is pressed again", async (t) => {
  await withComposer(t, async ({ typeKeysBeforeRender, press, requests }) => {
    await typeKeysBeforeRender("Improve search", "Enter", "Improve search and filters");
    assert.equal(requests.length, 0);
    await press("Enter", { code: "Enter", ctrlKey: true });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.text, "Improve search and filters");
  });
});

test("still allowed: Enter after the note has rendered sends it once, as before", async (t) => {
  await withComposer(t, async ({ type, press, requests }) => {
    await type("Improve search");
    await press("Enter", { code: "Enter", ctrlKey: true });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.text, "Improve search");
  });
});

test("still refused: Enter on an empty box sends nothing", async (t) => {
  await withComposer(t, async ({ typeKeysBeforeRender, press, requests }) => {
    await typeKeysBeforeRender("   ", "Enter");
    await press("Enter", { code: "Enter", ctrlKey: true });
    assert.equal(requests.length, 0);
  });
});
