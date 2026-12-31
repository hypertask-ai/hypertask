const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const task = (title, label, priority) => ({ title, label, priority, dueInDays: null });
const board = {
  name: "Launch",
  views: [
    { title: "Fix-It", filterType: "label", filterValue: "design" },
    { title: "Fix It", filterType: "label", filterValue: "copy" },
    { title: "Urgent", filterType: "priority", filterValue: "1" },
  ],
  columns: [
    { title: "To Do", tasks: [task("A", " Design ", 1), task("B", "design", null), task("C", "Copy", 1)] },
    { title: "Done", tasks: [task("D", null, 1)] },
  ],
};
const owner = { userId: 1, googleAccountId: "google", teamId: "team" };
const guestBoard = ({ provisionGuestBoard }) => provisionGuestBoard("launch", owner);
const guest = ({ provisionGuest }) => provisionGuest("");

async function run(invoke, failing = []) {
  const waves = [];
  const calls = {};
  const pending = [];
  let taskId = 0;
  const results = {
    "project_View.findUniqueOrThrow": () => ({ id: "pv", default_view: { id: "default" }, project: { section: [] } }),
    "label.create": ({ data }) => ({ id: `label-${data.value}` }),
    "view.create": ({ data }) => ({ id: `view-${data.title}` }),
    task: () => ({ task: { id: ++taskId } }),
    slug: (title) => title.toLowerCase().replace(/[^a-z]+/g, "-"),
  };
  const gated = (name) => (args) => {
    (calls[name] ??= []).push(args);
    return new Promise((resolve, reject) => pending.push({
      name,
      release: () => failing.includes(name)
        ? reject(Object.assign(new Error(name), { args }))
        : resolve(results[name]?.(args) ?? { id: 1 }),
    }));
  };
  const db = new Proxy({}, {
    get: (_, model) => model === "$transaction"
      ? async (work) => (typeof work === "function" ? work(db) : Promise.all(work))
      : new Proxy({}, { get: (__, method) => gated(`${model}.${method}`) }),
  });
  const provisioning = loadModule("src/lib/demo/provisionGuest.ts", {
    "@prisma/client": {},
    "@/lib/prisma": { default: db },
    "@/lib/constants/constants": { PriorityConstants: [{ priority_index: 1, Priority_Value: "Urgent" }] },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/helperFunctions/helperFunctions": { getSequentialLetters: () => "DEMO" },
    "@/utils/controllers/projects/create": { createProjectViewAndCreateDefault: gated("defaultView") },
    "@/utils/controllers/projects/createProjectWithStableName": { createProvisionedProjectWithStableName: async () => ({ id: 15 }) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { getUniqueSlug: (_, title) => gated("slug")(title) },
    "@/utils/controllers/tasks/createTaskCore": { createProvisionedTaskCore: gated("task") },
    "./generateDemoBoard": { generateDemoBoard: async () => board },
    "./guest": { GUEST_UID_PREFIX: "guest_" },
  });
  const outcome = invoke(provisioning).then((value) => ({ value }), (error) => ({ error }));
  for (await settle(); pending.length; await settle()) {
    waves.push(pending.map(({ name }) => name).sort().join(" "));
    pending.splice(0).reverse().forEach(({ release }) => release());
  }
  return { waves, calls, ...(await outcome) };
}

test("a generated board overlaps setup, task links, activity and view creation", async () => {
  const { waves, calls, value } = await run(guestBoard);
  assert.equal(value.projectId, 15);
  assert.deepEqual(waves, [
    "label.create label.create member.create section.create", "section.create",
    "task", "assignees.create taskLabel.create",
    "task", "taskLabel.create",
    "task", "assignees.create taskLabel.create",
    "task", "assignees.create",
    "defaultView team_Activity.update",
    "project_View.findUniqueOrThrow",
    "slug slug slug",
    "view.create view.create view.create",
    "view_Last_Used.create view_Last_Used.create view_Last_Used.create",
    "project_View.update user_Project_View.upsert",
  ]);
  assert.deepEqual(calls["section.create"].map(({ data }) => data.section_title), ["To Do", "Done"]);
  assert.deepEqual(calls["label.create"].map(({ data }) => data.value), ["Design", "Copy"]);
  assert.deepEqual(calls["taskLabel.create"].map(({ data }) => data.labelId), ["label-Design", "label-Design", "label-Copy"]);
  assert.deepEqual(calls["view.create"].map(({ data }) => data.slug), ["fix-it", "fix-it-2", "urgent"]);
  assert.deepEqual(calls["project_View.update"][0].data.default_view_order, ["default", "view-Fix-It", "view-Fix It", "view-Urgent"]);
});

test("a new guest overlaps account rows, then inbox seeding with activity and views", async () => {
  const { waves } = await run(guest);
  assert.equal(waves[1], "userPicture.create userSetting.create user_Activity.create");
  assert.ok(waves.includes("agent.create defaultView team_Activity.update"));
});

test("overlapped failures surface in the original write order", async () => {
  for (const [invoke, failing] of [
    [guestBoard, ["member.create", "section.create", "label.create"]],
    [guestBoard, ["section.create", "label.create"]],
    [guestBoard, ["assignees.create", "taskLabel.create"]],
    [guestBoard, ["team_Activity.update", "defaultView"]],
    [guest, ["userSetting.create", "userPicture.create", "user_Activity.create"]],
    [guest, ["userPicture.create", "user_Activity.create"]],
    [guest, ["agent.create", "team_Activity.update", "defaultView"]],
  ]) assert.equal((await run(invoke, failing)).error?.message, failing[0]);
  assert.equal((await run(guestBoard, ["view.create"])).error.args.data.title, "Fix-It");
});
