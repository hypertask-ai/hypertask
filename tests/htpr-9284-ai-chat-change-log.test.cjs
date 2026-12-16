const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-9284-ai-chat-change-log";
const OWNER = 10;
const MEMBER = 20;
const TEAM = "team-1";

function world(options = {}) {
  const state = {
    flag: options.flag ?? true,
    userId: options.userId ?? OWNER,
    teamOwner: options.teamOwner ?? OWNER,
    teamExists: options.teamExists ?? true,
    rows: options.rows ?? [],
    users: options.users ?? [],
    logCalls: [],
    userCalls: [],
  };
  const prisma = {
    team: {
      findUnique: async ({ where, select }) => {
        assert.deepEqual(where, { id: TEAM });
        assert.deepEqual(select, { id: true, googleAccount: { select: { userId: true } } });
        return state.teamExists ? { id: TEAM, googleAccount: { userId: state.teamOwner } } : null;
      },
    },
    logs: {
      findMany: async (query) => {
        state.logCalls.push(query);
        return state.rows;
      },
    },
    user: {
      findMany: async (query) => {
        state.userCalls.push(query);
        return state.users.filter((person) => query.where.id.in.includes(person.id));
      },
    },
  };
  const route = loadModule("src/app/api/teams/ai-chat-change-log/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => (state.userId === null ? null : { id: state.userId }) },
    "@/lib/flags": stubFlags({ [FLAG]: () => state.flag }),
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
  });
  return { state, GET: route.GET };
}

function request(teamId = TEAM) {
  const url = new URL("https://app.hypertask.ai/api/teams/ai-chat-change-log");
  if (teamId !== undefined) url.searchParams.set("teamId", teamId);
  return new NextRequest(url);
}

test("flag off returns 404 Not available and reads no log rows", async () => {
  const { state, GET } = world({ flag: false });
  const response = await GET(request());
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Not available" });
  assert.equal(state.logCalls.length, 0);
  assert.equal(state.userCalls.length, 0);
});

test("a non-owner team member gets 403 and cannot read the log", async () => {
  const { state, GET } = world({ userId: MEMBER, teamOwner: OWNER });
  const response = await GET(request());
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Only the team owner can read this log" });
  assert.equal(state.logCalls.length, 0);
  assert.equal(state.userCalls.length, 0);
});

test("the team owner gets strictly team-scoped parsed entries with people names", async () => {
  const rows = [
    {
      id: 7,
      createdAt: new Date("2026-12-16T10:00:00.000Z"),
      log: JSON.stringify({ event: "ai_team_setting", action: "apply", who: OWNER, what: "New label on Alpha", kind: "team-label", from: "No label", to: "Bug", teamId: TEAM, proposalId: "p1" }),
    },
    {
      id: 8,
      createdAt: new Date("2026-12-16T09:30:00.000Z"),
      log: JSON.stringify({ event: "ai_team_setting_extra", action: "apply", who: MEMBER, what: "Other event", from: "No label", to: "Bug", teamId: TEAM }),
    },
    {
      id: 9,
      createdAt: new Date("2026-12-16T09:20:00.000Z"),
      log: JSON.stringify({ event: "ai_team_setting", action: "apply", who: MEMBER, what: "Prefix team trap", from: "No label", to: "Bug", teamId: "team-1-other" }),
    },
    {
      id: 10,
      createdAt: new Date("2026-12-16T09:10:00.000Z"),
      log: JSON.stringify({ event: "ai_team_setting", action: "undo", who: MEMBER, what: "Other team change", from: "Bug", to: "No label", teamId: "team-2" }),
    },
    {
      id: 11,
      createdAt: new Date("2026-12-16T09:05:00.000Z"),
      log: "not json",
    },
    {
      id: 12,
      createdAt: new Date("2026-12-16T09:00:00.000Z"),
      log: JSON.stringify({ event: "ai_team_setting", action: "apply", who: 30, what: "Remove person from Alpha", kind: "team-member", from: "Member", to: "Removed", teamId: TEAM, proposalId: "p2" }),
    },
  ];
  const users = [
    { id: OWNER, displayName: "Owner Name", email: "owner@example.test" },
    { id: 30, displayName: "  ", email: "thirty@example.test" },
  ];
  const { state, GET } = world({ rows, users });
  const response = await GET(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), {
    entries: [
      { id: 7, when: "2026-12-16T10:00:00.000Z", who: OWNER, whoName: "Owner Name", action: "apply", what: "New label on Alpha", from: "No label", to: "Bug" },
      { id: 12, when: "2026-12-16T09:00:00.000Z", who: 30, whoName: "thirty@example.test", action: "apply", what: "Remove person from Alpha", from: "Member", to: "Removed" },
    ],
  });
  assert.deepEqual(state.logCalls, [{
    where: {
      type: "Team",
      status: "Normal",
      AND: [
        { log: { contains: '"event":"ai_team_setting"' } },
        { log: { contains: '"teamId":"team-1"' } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, log: true, createdAt: true },
  }]);
  assert.deepEqual(state.userCalls, [{ where: { id: { in: [OWNER, 30] } }, select: { id: true, displayName: true, email: true } }]);
});
