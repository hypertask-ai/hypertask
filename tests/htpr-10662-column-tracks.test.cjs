const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { reservedColumnTracks } = loadModule("src/lib/boardStartup/columnTracks.ts");
const homepage = fs.readFileSync(
  path.join(__dirname, "../src/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage.tsx"),
  "utf8",
);

test("the board reserves one track for every visible column", () => {
  assert.equal(reservedColumnTracks(4, true), "repeat(4, minmax(280px, 535px))");
  assert.equal(reservedColumnTracks(1, false), "repeat(1, minmax(322px, 535px))");
});

test("a board without visible columns reserves nothing", () => {
  assert.equal(reservedColumnTracks(0, true), undefined);
});

test("reserved tracks have the same size as tracks the grid adds later", () => {
  for (const railShown of [true, false]) {
    const size = reservedColumnTracks(2, railShown).match(/minmax\((\d+px), (\d+px)\)/);
    assert.ok(homepage.includes(`auto-cols-[minmax(${size[1]},${size[2]})]`));
  }
});
