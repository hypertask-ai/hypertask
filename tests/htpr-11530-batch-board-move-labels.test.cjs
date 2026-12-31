const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const prismaClient = require("@prisma/client");
const { stubFlags } = require("./helpers/flags.cjs");

const labelFlag = "htpr-11158-board-move-labels";
const destinationBoard = 20;

function labelMover(valuesByTask, destinationLabels) {
  const labels = [...destinationLabels];
  const calls = { findMany: 0, createManyAndReturn: 0, findFirst: 0, create: 0 };
  const links = Object.entries(valuesByTask).flatMap(([taskId, values]) =>
    values.map((value) => ({ id: `${taskId}-${value}`, taskId: Number(taskId), labelId: `old-${value}`, label: { value } })));
  const client = {
    label: {
      findMany: async ({ where }) => {
        calls.findMany += 1;
        return labels.filter((row) => row.projectId === where.projectId && where.value.in.includes(row.value));
      },
      createManyAndReturn: async ({ data }) => {
        calls.createManyAndReturn += 1;
        const rows = data.map((row) => ({ ...row, id: `new-${row.value}` }));
        labels.push(...rows);
        return [...rows].reverse();
      },
      findFirst: async () => { calls.findFirst += 1; return null; },
      create: async ({ data }) => { calls.create += 1; return { ...data, id: `single-${data.value}` }; },
    },
    taskLabel: {
      findMany: async ({ where }) => links.filter((row) => row.taskId === where.taskId),
      createMany: async ({ data }) => {
        for (const link of data) links.push({ id: `${link.taskId}-${link.labelId}`, ...link });
      },
      deleteMany: async ({ where }) => {
        const kept = links.filter((row) => !where.id.in.includes(row.id) || where.labelId.notIn.includes(row.labelId));
        links.splice(0, links.length, ...kept);
      },
    },
  };
  client.$transaction = (run) => run(client);
  const { duplicateTags } = load("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@/lib/prisma": { default: client },
    "@prisma/client": prismaClient,
    "@/utils/generateRank": { default: () => "rank" },
    "./getNextUniqueTaskIndex": {},
    "date-fns": {},
    "@/utils/controllers/tasks/duedateQueue": {},
    "@/utils/controllers/tasks/single": {},
    "@/lib/api/errorMessage": {},
    "@/utils/controllers/assignees/autoAssignForSection": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/projects/archivedBoardTickets": {},
    "../turbopuffer/turbopufferHelper": {},
    "@/lib/flags": { HTPR_11158_BOARD_MOVE_LABELS_FLAG: labelFlag, ...stubFlags({ [labelFlag]: true }) },
  });
  const linkedTo = (taskId) => links.filter((row) => row.taskId === taskId).map((row) => row.labelId).sort();
  return { calls, duplicateTags, linkedTo };
}

test("a board move resolves all labels in one lookup and one create, then reuses them for the next ticket", async () => {
  const { calls, duplicateTags, linkedTo } = labelMover(
    { 1: ["bug", "ui", "api"], 2: ["api", "bug"] },
    [{ id: "dest-ui", value: "ui", projectId: destinationBoard }, { id: "elsewhere-bug", value: "bug", projectId: 30 }],
  );
  const labelIdByValue = new Map();

  await duplicateTags(1, destinationBoard, 6, labelIdByValue);
  assert.deepEqual(calls, { findMany: 1, createManyAndReturn: 1, findFirst: 0, create: 0 });
  assert.deepEqual(Object.fromEntries(labelIdByValue), { ui: "dest-ui", bug: "new-bug", api: "new-api" });
  assert.deepEqual(linkedTo(1), ["dest-ui", "new-api", "new-bug"]);

  await duplicateTags(2, destinationBoard, 6, labelIdByValue);
  assert.deepEqual(calls, { findMany: 1, createManyAndReturn: 1, findFirst: 0, create: 0 });
  assert.deepEqual(linkedTo(2), ["new-api", "new-bug"]);
});
