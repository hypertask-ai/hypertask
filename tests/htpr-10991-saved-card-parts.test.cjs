const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("the page sends the saved details, and the standard ones when none are saved", async () => {
  const read = (answer) => loadModule("src/lib/kanban/savedCardParts.ts", {
    "@/utils/controllers/users/fetch_preferences": { fetchUserPreferenceController: async () => answer },
  }).savedCardParts(985);
  assert.deepEqual(await read({ status: 200, res: { cardParts: { people: true, priority: true } } }), ["people", "priority"]);
  assert.deepEqual(await read({ status: 200, res: {} }), ["people", "ticketNumber", "inboxIcon", "tags"]);
  assert.equal(await read({ status: 500, res: {} }), undefined);
});
