const assert = require("node:assert/strict");
const test = require("node:test");

const { withPalette } = require('./helpers/compose-task-palette-fixture.cjs');
const writer = () => document.querySelector("[data-compose-task-writer]");

test("phone New Task sheet hides the footer", async (t) => {
  await withPalette(t, { mobile: true, tab: "compose" }, async () => {
    assert.equal(writer().textContent.includes("Esc Close"), false);
  });
});

test("Escape still closes New Task", async (t) => {
  await withPalette(t, { tab: "compose" }, async ({ press, values, input }) => {
    assert.equal(document.activeElement, input());
    assert.equal(values.get("showCommandsAtom").show, true);
    const event = await press("Escape", { code: "Escape" });
    assert.equal(event.defaultPrevented, true);
    assert.equal(values.get("showCommandsAtom").show, false);
    assert.equal(writer(), null);
  });
});
