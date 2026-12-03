const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const TIME_ROUTES = [
  "src/app/api/time/entries/route.ts",
  "src/app/api/time/log/route.ts",
  "src/app/api/time/pause/route.ts",
  "src/app/api/time/resume/route.ts",
  "src/app/api/time/start/route.ts",
  "src/app/api/time/stop/route.ts",
];

const timeSchemas = loadModule("src/app/api/time/_lib/schemas.ts");

function parsed(schema, value) {
  return schema.safeParse(value);
}

function accepted(schema, value, ...expected) {
  const result = schema.safeParse(value);
  assert.equal(result.success, true, `${JSON.stringify(value) ?? "undefined"} must be accepted`);
  if (expected.length > 0) assert.deepEqual(result.data, expected[0]);
}

function rejected(schema, value) {
  assert.equal(parsed(schema, value).success, false, `${JSON.stringify(value)} must be rejected`);
}

test("every time body route validates with a zod schema", () => {
  for (const file of TIME_ROUTES) {
    const source = read(file);
    assert.match(source, /from "zod"/, `${file} must import zod`);
    assert.match(source, /\.safeParse\(/, `${file} must parse its body with safeParse`);
    assert.doesNotMatch(source, /as any/, `${file} must not cast the request body`);
    assert.doesNotMatch(
      source,
      /await (?:request|req)\.json\(\);/,
      `${file} must guard the JSON read so a syntax error cannot escape`,
    );
  }
});

test("time routes read JSON behind a catch", () => {
});

test("time task and entry ids accept numbers and numeric strings only", () => {
  const taskId = timeSchemas.positiveIntegerId("taskId");
  accepted(taskId, 5, 5);
  accepted(taskId, "5", 5);
  accepted(taskId, "0012", 12);
  rejected(taskId, 0);
  rejected(taskId, -3);
  rejected(taskId, 1.5);
  rejected(taskId, "5abc");
  rejected(taskId, "");
  rejected(taskId, null);
  rejected(taskId, true);
  rejected(taskId, {});
  rejected(taskId, [5]);
});

test("time minutes accept whole numbers and leave the 1 to 1440 range to the minutes helper", () => {
  accepted(timeSchemas.timeMinutesSchema, 1);
  accepted(timeSchemas.timeMinutesSchema, 45);
  accepted(timeSchemas.timeMinutesSchema, 1440);
  for (const value of ["30", "1abc", true, [30], 1.5, 1.0001, null, undefined]) {
    rejected(timeSchemas.timeMinutesSchema, value);
  }
});

test("time entry dates require a non-empty string, updates allow the field to be omitted", () => {
  accepted(timeSchemas.requiredTimeDateSchema, "2026-02-03");
  for (const value of ["", null, undefined, 20260203, {}]) {
    rejected(timeSchemas.requiredTimeDateSchema, value);
  }
  accepted(timeSchemas.optionalTimeDateSchema, "2026-02-03");
  accepted(timeSchemas.optionalTimeDateSchema, undefined);
  rejected(timeSchemas.optionalTimeDateSchema, null);
  rejected(timeSchemas.optionalTimeDateSchema, 20260203);
});

test("time notes keep the optional string, accept null and ignore an out of range timezone offset", () => {
  accepted(timeSchemas.timeNoteSchema, "Logged from the board", "Logged from the board");
  accepted(timeSchemas.timeNoteSchema, null, undefined);
  accepted(timeSchemas.timeNoteSchema, undefined, undefined);
  rejected(timeSchemas.timeNoteSchema, 12);
  accepted(timeSchemas.timezoneOffsetMinutesSchema, 0, 0);
  accepted(timeSchemas.timezoneOffsetMinutesSchema, -330, -330);
  accepted(timeSchemas.timezoneOffsetMinutesSchema, 900, undefined);
  accepted(timeSchemas.timezoneOffsetMinutesSchema, "60", undefined);
  accepted(timeSchemas.timezoneOffsetMinutesSchema, null, undefined);
});
