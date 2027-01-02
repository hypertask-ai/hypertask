const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const accessWhere = {
  teamId: { not: null },
  OR: [{ ownerId: 6 }, { members: { some: { userId: 6, agentId: null } } }],
};
const sessionStub = { getSessionUser: async () => ({ userId: 6 }) };

function recordingRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return result;
    },
  };
}

function nextTasks(project, tasks) {
  const { createNextTasksTool } = loadModule("src/lib/ai/tools/nextTasks.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: { project: { findFirst: project.read }, task: { findMany: tasks.read } } },
    "@/app/api/ai/chat/stream/bulkTools": { buildLimitedScanMetadata: () => ({ truncated: false }) },
    "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: async () => new Map() },
    "@/lib/mcp/boards/columnRole": { columnRole: () => "todo" },
    "@/lib/mcp/tasks/priorityScore": { priorityScore: () => 7 },
    "@/lib/mcp/tasks/otherAgentAssignee": { otherAgentAssigneeWhere: () => ({}) },
    "@/lib/mcp/tasks/takenWork": { hasOpenRecordedBlocker: () => false, takenWorkWhere: () => ({}) },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, page) => page },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
  });
  const tool = createNextTasksTool({ sendStatus: () => undefined, user: { id: 6 }, actingAgentId: null }).hypertask_next_tasks;
  return tool.execute(tool.inputSchema.parse({ project_id: 15 }));
}

test("next tasks joins the board sections and the task scan", async () => {
  const project = recordingRead({ id: 15, section: [{ section_title: "Todo", isDone: false }] });
  const tasks = recordingRead([
    {
      id: 42,
      ticketNumber: "TST-42",
      title: "Ticket",
      section: "Todo",
      priority: { Priority_Value: "High" },
      dueDate: new Date("2027-01-05T00:00:00.000Z"),
      createdAt: new Date("2027-01-01T00:00:00.000Z"),
      taskLabels: [{ label: { id: "label-1", value: "Speed" } }],
      relatedFromTasks: [],
      relatedToTasks: [],
    },
  ]);

  assert.deepEqual(await nextTasks(project, tasks), {
    success: true,
    tasks: [
      {
        id: 42,
        ticketNumber: "TST-42",
        title: "Ticket",
        section: "Todo",
        priority: "High",
        dueDate: "2027-01-05T00:00:00.000Z",
        score: 7,
        labels: [{ id: "label-1", name: "Speed" }],
      },
    ],
    total: 1,
    truncated: false,
  });
  assert.deepEqual(project.queries, [
    {
      relationLoadStrategy: "join",
      where: { id: 15, status: "Normal", ...accessWhere },
      select: {
        id: true,
        section: { where: { deleted: false }, select: { section_title: true, isDone: true } },
      },
    },
  ]);
  assert.equal(tasks.queries.length, 1);
  assert.equal(tasks.queries[0].relationLoadStrategy, "join");
});

test("next tasks stops before the task scan when the board is not accessible", async () => {
  const project = recordingRead(null);
  const tasks = recordingRead([]);

  assert.deepEqual(await nextTasks(project, tasks), {
    success: false,
    error: "Project not found or access denied",
  });
  assert.equal(tasks.queries.length, 0);
});

async function getFollowers(task, followers) {
  const taskRead = recordingRead(task);
  const handler = loadModule("src/pages/api/follower/getFollower.ts", {
    "@/lib/prisma": { default: { task: { findFirst: taskRead.read }, follower: { findMany: followers.read } } },
    "@/lib/auth/getSessionUser": sessionStub,
  }).default;
  const reply = { headers: {} };
  const res = {
    setHeader: (name, value) => {
      reply.headers[name] = value;
    },
    status: (status) => {
      reply.status = status;
      return res;
    },
    json: (body) => {
      reply.body = body;
    },
  };
  await handler({ method: "POST", headers: {}, body: { taskId: 42 } }, res);
  return { reply, taskQueries: taskRead.queries };
}

function follower(id, userId, agentId) {
  const profile = { id: agentId ?? userId, displayName: `Follower ${id}`, photoURL: null };
  return {
    id,
    taskId: 42,
    userId,
    agentId,
    mentionById: null,
    mentionAt: null,
    user: agentId ? null : profile,
    agent: agentId ? profile : null,
  };
}

const creator = follower(1, 6, null);
const member = follower(2, 7, null);
const agent = follower(3, null, "agent-1");

for (const [name, task, expected] of [
  ["a person", { userId: 6, agentId: null }, [member, agent]],
  ["an agent", { userId: 6, agentId: "agent-1" }, [creator, member]],
]) {
  test(`followers join their profiles and leave out the creator when it is ${name}`, async () => {
    const followers = recordingRead([creator, member, agent]);
    const { reply, taskQueries } = await getFollowers(task, followers);

    assert.deepEqual(reply, {
      status: 200,
      body: expected,
      headers: { "Cache-Control": "public, s-maxage=100" },
    });
    const profileSelect = { select: { id: true, displayName: true, photoURL: true } };
    assert.deepEqual(followers.queries, [
      {
        relationLoadStrategy: "join",
        where: { taskId: 42 },
        select: {
          id: true,
          taskId: true,
          userId: true,
          agentId: true,
          mentionById: true,
          mentionAt: true,
          user: profileSelect,
          agent: profileSelect,
        },
      },
    ]);
    assert.deepEqual(taskQueries, [
      { where: { id: 42, project: accessWhere }, select: { userId: true, agentId: true } },
    ]);
  });
}

async function getTeamMembers(team) {
  const owner = recordingRead({ id: 1, displayName: "Owner" });
  const members = recordingRead([{ user: { id: 2, displayName: "Member" } }]);
  const { GET } = loadModule("src/app/api/members/getAllTeamMembers/route.ts", {
    "@/lib/auth/getSessionUser": sessionStub,
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliAuthorization: () => undefined },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
    "@/lib/prisma": {
      default: {
        team: { findUnique: team.read },
        member_Team: { findMany: members.read },
        user: { findUnique: owner.read },
      },
    },
  });
  const response = await GET(new Request("https://example.invalid/api/members/getAllTeamMembers?teamId=team-1"));
  return { status: response.status, body: await response.json(), ownerQueries: owner.queries };
}

test("team members joins the team owner account and keeps the owner and member payload", async () => {
  const team = recordingRead({ googleAccount: { userId: 1 } });

  assert.deepEqual(await getTeamMembers(team), {
    status: 200,
    body: { owner: { id: 1, displayName: "Owner" }, members: [{ id: 2, displayName: "Member" }] },
    ownerQueries: [{ where: { id: 1 } }],
  });
  assert.deepEqual(team.queries, [
    {
      relationLoadStrategy: "join",
      where: { id: "team-1" },
      select: { googleAccount: { select: { userId: true } } },
    },
  ]);
});

test("team members still answers 404 for a missing team", async () => {
  assert.deepEqual(await getTeamMembers(recordingRead(null)), {
    status: 404,
    body: { message: "Team not found" },
    ownerQueries: [],
  });
});
