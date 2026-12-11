const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { configureActor, fixture } = require("./helpers/agent-board-scope.cjs");

function tasksRoute(f) {
  return f.load("src/lib/mcp/operations/tasks/operation.ts", {}).GET;
}

function ask(query) {
  return new NextRequest(`http://localhost/api/mcp/tasks?${query}`);
}

async function bodyOf(response) {
  return response.json();
}

test("a member can list tasks on an archived board", async () => {
  const f = fixture();
  const archived = f.projects.find((project) => project.id === 4060);
  const hidden = f.projects.find((project) => project.id === 2128);
  archived.status = "Archive";
  hidden.status = "Archive";
  const route = tasksRoute(f);

  const listed = await route(ask("project_id=4060"));
  assert.equal(listed.status, 200);
  const listedBody = await bodyOf(listed);
  assert.equal(listedBody.success, true);
  assert.deepEqual(listedBody.tasks.map((task) => task.projectId), [4060]);

  const byBoard = await route(ask("board_id=4060"));
  assert.equal(byBoard.status, 200);
  assert.deepEqual((await bodyOf(byBoard)).tasks.map((task) => task.projectId), [4060]);

  const stranger = await route(ask("project_id=2128"));
  assert.equal(stranger.status, 403);
  assert.equal((await bodyOf(stranger)).error, "Project not found or access denied");

  archived.status = "Deleted";
  const deleted = await route(ask("project_id=4060"));
  assert.equal(deleted.status, 403);
  assert.equal((await bodyOf(deleted)).error, "Project not found or access denied");
  archived.status = "Archive";

  const open = await route(ask("project_id=15"));
  assert.equal(open.status, 200);
  assert.deepEqual((await bodyOf(open)).tasks.map((task) => task.projectId), [15]);

  const unnamed = await route(ask("limit=50"));
  assert.equal(unnamed.status, 200);
  assert.deepEqual((await bodyOf(unnamed)).tasks.map((task) => task.projectId), [15]);

  configureActor(f, "human");
  const human = await route(ask("project_id=4060"));
  assert.equal(human.status, 200);
  assert.deepEqual((await bodyOf(human)).tasks.map((task) => task.projectId), [4060]);

  archived.ownerId = 99;
  archived.members = [];
  const outsider = await route(ask("project_id=4060"));
  assert.equal(outsider.status, 403);
  assert.equal((await bodyOf(outsider)).error, "Project not found or access denied");
});
