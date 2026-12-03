const assert = require('node:assert/strict');
const test = require('node:test');
const { NextRequest } = require('next/server');
const { fixture } = require('./helpers/agent-board-scope.cjs');

const request = () => new NextRequest('https://app.hypertask.ai/api/mcp/projects');

function projectsRoute() {
  const f = fixture();
  const crashes = [];
  const GET = f.load('src/lib/mcp/operations/projects/operation.ts', {
    '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (_request, error) => crashes.push(error) },
  }).GET;
  return { ...f, GET, crashes };
}

test('a board read names its team', async () => {
  const f = projectsRoute();
  const body = await (await f.GET(request())).json();
  assert.deepEqual(body.projects.map(project => [project.id, project.teamId]), [[15, 'team'], [4060, 'team']]);
  assert.equal(body.total, 2);
  assert.deepEqual(f.crashes, []);
});

test('the rest of the board read is unchanged', async () => {
  const f = projectsRoute();
  const body = await (await f.GET(request())).json();
  const [first] = body.projects;
  assert.equal(first.name, 'Board 15');
  assert.equal(first.title, 'Board 15');
  assert.equal(first.status, 'Normal');
  assert.equal(first.ownerId, f.user.id);
  assert.deepEqual(body.projects.map(project => project.id), [15, 4060]);
  assert.equal(body.limit, 50);
  assert.equal(body.nextCursor, null);
  assert.deepEqual(f.crashes, []);
});
