const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const featureMap = path.join(root, ".claude/skills/verify-qa/reference/feature-map");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("the My Tasks check recipe names the real route, control and visible title", () => {
  const recipe = fs.readFileSync(path.join(featureMap, "mcp-task-lookup.md"), "utf8");
  assert.match(recipe, /`\/my-tasks`/);
  assert.match(recipe, /clicks the real `Sort My Tasks` button/);
  assert.match(recipe, /expects the visible text `My Tasks`/);
  assert.match(recipe, /Never expect the page heading, a documentation title, or help wording on `\/my-tasks`/);
  assert.match(read("src/app/my-tasks/MyTasks.tsx"), /data-testid="my-tasks-title">My Tasks</);
  assert.match(read("src/app/my-tasks/MyTasks.tsx"), /data-testid="my-tasks-list"/);
  assert.match(read("src/app/my-tasks/MyTasksViewControls.tsx"), /label="Sort My Tasks"/);
  assert.match(read("src/components/PageComponents/Kanban/HeaderComponents/ShellViewControls.tsx"), /aria-label=\{label\}/);
});

test("the Trash and Archive check recipe expects the real page text and Trash route", () => {
  const recipe = fs.readFileSync(path.join(featureMap, "trash-and-permanent-delete.md"), "utf8");
  assert.match(recipe, /`\/trash\/<boardId>` is the only page that prints `Trash`; `\/archived` never prints `Trash`/);
  assert.match(recipe, /The Archive page prints `Tasks Archive` and `Inbox Archive`/);
  assert.match(recipe, /must not plan click actions on `Inbox Archive`, `Tasks Archive`, or a scope label/);
  assert.match(recipe, /never plan a click action on `Trash2` or `RotateCcw`/);
  assert.match(recipe, /Open `\/archived` and confirm the visible text `Tasks Archive`, `Inbox Archive`, `Active boards`/);
  assert.match(recipe, /open `\/trash\/<boardId>` and expect the heading text `Trash`/);
  const archive = read("src/app/archived/ArchivedComp.tsx");
  assert.match(archive, /curr:"Tasks Archive"/);
  assert.match(archive, /curr:"Inbox Archive"/);
  assert.match(archive, /label: "Active boards"/);
  assert.doesNotMatch(archive, /Trash/);
  assert.match(read("src/components/PageComponents/Trash/TrashComp.tsx"), /title=\{`\$\{project\.title\} - Trash`\}/);
});

test("plans built from both recipes use accepted actions and visible text from the app", async () => {
  const { parsePlan } = await import("../scripts/pstack-verifier.mjs");
  const myTasks = parsePlan(JSON.stringify({
    actions: [{ op: "goto", path: "/my-tasks" }, { op: "click", text: "Sort My Tasks" }],
    expect: [{ text: "My Tasks" }],
  }));
  assert.deepEqual(myTasks.expect, [{ text: "My Tasks" }]);
  const trash = parsePlan(JSON.stringify({
    actions: [{ op: "goto", path: "/trash/{id}" }],
    expect: [{ text: "Trash" }],
  }));
  assert.deepEqual(trash.actions, [{ op: "goto", path: "/trash/{id}" }]);
  const archive = parsePlan(JSON.stringify({
    actions: [{ op: "goto", path: "/archived" }],
    expect: [{ text: "Tasks Archive" }, { text: "Inbox Archive" }],
  }));
  assert.equal(archive.expect.length, 2);
  const inboxArchive = parsePlan(JSON.stringify({
    actions: [{ op: "goto", path: "/archived?inbox=true" }],
    expect: [{ text: "Inbox Archive" }],
  }));
  assert.equal(inboxArchive.actions[0].path, "/archived?inbox=true");
});
