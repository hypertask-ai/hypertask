const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const schemas = read("src/app/api/my-tasks/_lib/schemas.ts");
const viewsRoute = read("src/app/api/my-tasks/views/route.ts");
const updateRoute = read("src/app/api/my-tasks/views/[viewId]/route.ts");
const snoozeRoute = read("src/app/api/my-tasks/snooze/route.ts");

test("personal task routes validate through one shared schema module", () => {
  for (const name of [
    "viewNameSchema",
    "myTasksIdSchema",
    "snoozeUntilSchema",
    "viewConfigPatchSchema",
    "VIEW_NAME_ERROR",
  ]) {
    assert.match(schemas, new RegExp(`export const ${name}`), name);
  }
  assert.match(viewsRoute, /from "\.\.\/_lib\/schemas"/);
  assert.match(updateRoute, /from "\.\.\/\.\.\/_lib\/schemas"/);
  assert.match(snoozeRoute, /from "\.\.\/_lib\/schemas"/);
});

test("creating a view rejects a missing or blank name with 400", () => {
  assert.match(viewsRoute, /viewCreateBodySchema\.safeParse/);
  assert.match(viewsRoute, /VIEW_NAME_ERROR \}, \{ status: 400 \}/);
  assert.doesNotMatch(viewsRoute, /typeof body\?\.name/);
});

test("updating a view rejects both config shapes and a non-boolean isDefault", () => {
  assert.match(updateRoute, /viewUpdateBodySchema\.safeParse/);
  assert.match(updateRoute, /Send config or configPatch, not both/);
  assert.match(updateRoute, /isDefault must be boolean/);
  assert.doesNotMatch(updateRoute, /hasOwn\(/);
});

test("snoozing validates ids and the date before the controller runs", () => {
  assert.match(snoozeRoute, /snoozeBodySchema\.safeParse/);
  assert.match(snoozeRoute, /parsed\.error\.issues\[0\]/);
  assert.doesNotMatch(snoozeRoute, /optionalFiniteNumber/);
  assert.ok(
    snoozeRoute.indexOf("snoozeBodySchema.safeParse") <
      snoozeRoute.indexOf("setMyTasksSnooze({ userId"),
  );
});
