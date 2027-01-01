const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const task = (title, label, priority) => ({ title, label, priority, dueInDays: null });
const board = {
  name: "Launch",
  views: [{ title: "Design", filterType: "label", filterValue: "design" }],
  columns: [
    { title: "To Do", tasks: [task("A", "Design", 1), task("B", null, null)] },
    { title: "In Progress", tasks: [task("C", null, null)] },
    { title: "Done", tasks: [task("D", null, null)] },
  ],
};
const owner = { userId: 1, googleAccountId: "google", teamId: "team" };
const narrowedWrites = [
  "member.create",
  "assignees.create",
  "taskLabel.create",
  "view.create",
  "view_Last_Used.create",
  "project_View.update",
  "user_Project_View.upsert",
];

async function provision(generated, { batch = true } = {}) {
  const calls = {};
  const tasks = [];
  const record = (name, result) => async (args) => {
    (calls[name] ??= []).push(args);
    return result(args);
  };
  const row = (data, index) => ({ ...data, id: 100 + index });
  const db = {
    $transaction: (work) => Promise.all(work),
    member: { create: record("member.create", () => ({ id: 1 })) },
    label: { create: record("label.create", ({ data }) => ({ ...data, id: `label-${data.value}` })) },
    section: {
      create: record("section.create", ({ data }) => row(data, calls["section.create"].length - 1)),
      ...(batch && {
        createManyAndReturn: record("section.createManyAndReturn", ({ data }) => data.map(row).reverse()),
      }),
    },
    assignees: { create: record("assignees.create", () => ({ id: 1 })) },
    taskLabel: { create: record("taskLabel.create", () => ({ id: 1 })) },
    team_Activity: { update: record("team_Activity.update", () => ({ id: "activity" })) },
    project_View: {
      findUniqueOrThrow: async () => ({ id: "pv", default_view: { id: "default" }, project: { section: [] } }),
      update: record("project_View.update", () => ({ id: "pv" })),
    },
    user_Project_View: { upsert: record("user_Project_View.upsert", () => ({ id: "upv" })) },
    view: { create: record("view.create", () => ({ id: "view" })) },
    view_Last_Used: { create: record("view_Last_Used.create", () => ({ id: "used" })) },
  };
  const { provisionGuestBoard } = loadModule("src/lib/demo/provisionGuest.ts", {
    "@prisma/client": {},
    "@/lib/prisma": { default: db },
    "@/lib/constants/constants": { PriorityConstants: [] },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/helperFunctions/helperFunctions": { getSequentialLetters: () => "DEMO" },
    "@/utils/controllers/projects/create": { createProjectViewAndCreateDefault: async () => {} },
    "@/utils/controllers/projects/createProjectWithStableName": {
      createProvisionedProjectWithStableName: async () => ({ id: 15 }),
    },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { getUniqueSlug: async () => "design" },
    "@/utils/controllers/tasks/createTaskCore": {
      createProvisionedTaskCore: async (input) => {
        tasks.push(input);
        return { task: { id: tasks.length } };
      },
    },
    "./generateDemoBoard": { generateDemoBoard: async () => generated },
    "./guest": { GUEST_UID_PREFIX: "guest_" },
  });
  await provisionGuestBoard("launch", owner);
  return {
    calls,
    placements: tasks.map(({ title, sectionId, sectionTitle }) => [title, sectionId, sectionTitle]),
  };
}

const expectedSections = [
  { projectId: 15, section_title: "To Do", ranking: "A0100" },
  { projectId: 15, section_title: "In Progress", ranking: "A0200" },
  { projectId: 15, section_title: "Done", ranking: "A0300" },
];
const expectedPlacements = [
  ["A", 100, "To Do"],
  ["B", 100, "To Do"],
  ["C", 101, "In Progress"],
  ["D", 102, "Done"],
];

test("guest board columns are inserted in one batch and tasks land in their own column", async () => {
  const { calls, placements } = await provision(board);
  assert.equal(calls["section.create"], undefined);
  assert.deepEqual(calls["section.createManyAndReturn"], [
    { data: expectedSections, select: { id: true, section_title: true, ranking: true } },
  ]);
  assert.deepEqual(placements, expectedPlacements);
});

test("columns are created in order when the client has no batch insert", async () => {
  const { calls, placements } = await provision(board, { batch: false });
  assert.deepEqual(calls["section.create"].map(({ data }) => data), expectedSections);
  assert.deepEqual(placements, expectedPlacements);
});

test("a single column uses a plain insert", async () => {
  const { calls } = await provision({ ...board, views: [], columns: board.columns.slice(0, 1) });
  assert.equal(calls["section.createManyAndReturn"], undefined);
  assert.equal(calls["section.create"].length, 1);
});

test("setup writes with unused results return only the id", async () => {
  const { calls } = await provision(board);
  for (const name of narrowedWrites) {
    assert.ok(calls[name]?.length, `${name} was not called`);
    for (const { select } of calls[name]) assert.deepEqual(select, { id: true }, name);
  }
  assert.equal(calls["label.create"][0].select, undefined);
});
