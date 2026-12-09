const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadGuestBoard({ isGuest, innerWidth }) {
  const previousWindow = global.window;
  global.window = { innerWidth };

  const exports = loadModule("src/lib/demo/guestBoardBuild.ts", {
    "./isGuestClient": {
      isGuestCookieUser: () => isGuest,
    },
    "./guestSeedTasks": {
      GUEST_SEED_TASKS: [],
      GUEST_SEED_TASKS_IN_PROGRESS: [],
      GUEST_SEED_TASK_TITLES: [
        "Seed task A",
        "Seed task B",
        "Seed task C",
        "Seed task D",
      ],
    },
  });

  return {
    ...exports,
    restore: () => {
      global.window = previousWindow;
    },
  };
}

const emptyBoard = { tasks: [] };

test("a desktop guest on an empty board builds the board", (t) => {
  const mod = loadGuestBoard({ isGuest: true, innerWidth: 1440 });
  t.after(mod.restore);
  assert.equal(mod.isGuestBoardBuild(emptyBoard), true);
});

test("a board that already has tasks chats instead of rebuilding", (t) => {
  const mod = loadGuestBoard({ isGuest: true, innerWidth: 1440 });
  t.after(mod.restore);
  assert.equal(mod.isGuestBoardBuild({ tasks: [{ id: 1 }] }), false);
});

test("an unhydrated board never counts as empty", (t) => {
  const mod = loadGuestBoard({ isGuest: true, innerWidth: 1440 });
  t.after(mod.restore);
  assert.equal(mod.isGuestBoardBuild({}), false);
  assert.equal(mod.isGuestBoardBuild(null), false);
});

test("signed-in users are never routed to the board generator", (t) => {
  const mod = loadGuestBoard({ isGuest: false, innerWidth: 1440 });
  t.after(mod.restore);
  assert.equal(mod.isGuestBoardBuild(emptyBoard), false);
});

test("mobile guests keep the normal chat", (t) => {
  const mod = loadGuestBoard({ isGuest: true, innerWidth: 500 });
  t.after(mod.restore);
  assert.equal(mod.isGuestBoardBuild(emptyBoard), false);
});

test("a board holding only the seed tasks still counts as empty", (t) => {
  const mod = loadGuestBoard({ isGuest: true, innerWidth: 1440 });
  t.after(mod.restore);
  assert.equal(
    mod.isGuestBoardBuild({
      tasks: [
        { title: "Seed task A" },
        { title: "Seed task B" },
        { title: "Seed task C" },
        { title: "Seed task D" },
      ],
    }),
    true,
  );
  assert.equal(
    mod.isGuestBoardBuild({ tasks: [{ title: "Seed task A" }, { title: "A real task" }] }),
    false,
  );
});
