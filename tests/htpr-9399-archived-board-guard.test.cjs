const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const GUARD_FILE = "src/utils/controllers/projects/archivedBoardTickets.ts";

function loadGuard() {
  assert.equal(fs.existsSync(GUARD_FILE), true, "archived board guard is not on this code");
  return load(GUARD_FILE, {});
}

test("an archived board refuses new tickets and names the board", async () => {
  const { assertBoardTakesNewTickets, ArchivedBoardTicketError } = loadGuard();
  await assert.rejects(
    assertBoardTakesNewTickets({ name: "project-11514", title: "Fleet CI & Infra", status: "Archive" }, 6),
    (error) => {
      assert.ok(error instanceof ArchivedBoardTicketError);
      assert.match(error.message, /Fleet CI & Infra/);
      assert.match(error.message, /archived/);
      return true;
    },
  );
});

test("a board that is not archived still accepts tickets", async () => {
  const { assertBoardTakesNewTickets, archivedBoardTicketRefusal } = loadGuard();
  assert.equal(await assertBoardTakesNewTickets({ name: "project-15", title: "Hypertask Product", status: "Normal" }, 6), undefined);
  assert.equal(await archivedBoardTicketRefusal({ name: "project-15", title: "Hypertask Product", status: "Normal" }, 6), null);
});
