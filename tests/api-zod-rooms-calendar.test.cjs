const test = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { loadModule } = require("./helpers/loadModule.cjs");

const { calendarViewFields } = loadModule("src/app/api/calendar/views/_schemas.ts", {
  "@prisma/client": {
    SortingMode: { CreatedAt: "CreatedAt", DueDate: "DueDate", Manual: "Manual" },
    SortingOrder: { Ascending: "Ascending", Descending: "Descending" },
  },
});

const calendarViewSchema = z.object(calendarViewFields).strict();

const validPayload = () => ({
  title: "Sprint Schedule",
  visibility: "Private",
  projectIds: [1, 42],
  taskFilters: {
    assignedToMe: false,
    updatedBy: [1],
    createdBy: [1],
    priority: [1, 2],
    assignees: [1],
    assigneeAgents: [],
    updatedByAgents: [],
    labels: ["bug"],
    size: [2],
    matchFilters: "ALL",
  },
  settings: {
    weekStartsOn: "monday",
    showWeekends: true,
    view: "week",
  },
  sort: {
    mode: "DueDate",
    order: "Ascending",
  },
});

test("calendar view schema accepts valid payloads", () => {
  assert.equal(calendarViewSchema.safeParse(validPayload()).success, true);
});

test("calendar view schema rejects int32 overflow, duplicate projectIds, and short titles", () => {
  const overflow = validPayload();
  overflow.projectIds = [2147483648];
  assert.equal(calendarViewSchema.safeParse(overflow).success, false);

  const dup = validPayload();
  dup.projectIds = [5, 5];
  assert.equal(calendarViewSchema.safeParse(dup).success, false);

  const shortTitle = validPayload();
  shortTitle.title = "a";
  assert.equal(calendarViewSchema.safeParse(shortTitle).success, false);
});
