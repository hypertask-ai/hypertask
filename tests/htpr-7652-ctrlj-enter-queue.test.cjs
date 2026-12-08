const assert = require("node:assert/strict");
const { test } = require("node:test");
const { notifyManager, defaultScheduler } = require("@tanstack/react-query");

const boardFromTextFlag = "htpr-7305-board-from-text";
const boards = [
  { id: 7, title: "QA Sandbox", uniqueIdentifier: "QASA" },
  { id: 8, title: "Hypertask Product", uniqueIdentifier: "HTPR" },
];
const { withPalette } = require('./helpers/compose-task-palette-fixture.cjs');

const enter = { code: "Enter", ctrlKey: true };

async function withColdBoards(t, check) {
  notifyManager.setScheduler(queueMicrotask);
  t.after(() => notifyManager.setScheduler(defaultScheduler));
  await withPalette(t, { tab: "compose", url: "/project?id=7", coldBoards: boards }, async (palette) => {
    palette.flags[boardFromTextFlag] = true;
    await palette.rerender();
    await check(palette);
  });
}

test("Enter pressed before the board list loads creates the ticket once when it arrives", async (t) => {
  await withColdBoards(t, async ({ type, press, requests, boardsArrive }) => {
    await type("Improve search in Hypertask Product");
    await press("Enter", enter);
    assert.equal(requests.length, 0, "nothing is sent before the board list is known");
    await boardsArrive();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.project.id, 8);
    assert.equal(requests[0].body.text, "Improve search in Hypertask Product");
  });
});

test("Enter pressed twice while boards load still sends only once", async (t) => {
  await withColdBoards(t, async ({ type, press, requests, boardsArrive }) => {
    await type("Improve search");
    await press("Enter", enter);
    await press("Enter", enter);
    await boardsArrive();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.project.id, 7);
  });
});

test("typing after Enter cancels the queued send until Enter is pressed again", async (t) => {
  await withColdBoards(t, async ({ type, press, requests, boardsArrive }) => {
    await type("Improve search");
    await press("Enter", enter);
    await type("Improve search and filters");
    await boardsArrive();
    assert.equal(requests.length, 0);
    await press("Enter", enter);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.text, "Improve search and filters");
  });
});

test("switching board-from-text off while Enter is held cancels the send", async (t) => {
  await withColdBoards(t, async ({ flags, rerender, type, press, requests, boardsArrive }) => {
    await type("Improve search");
    await press("Enter", enter);
    flags[boardFromTextFlag] = false;
    await rerender();
    await boardsArrive();
    assert.equal(requests.length, 0);
  });
});
