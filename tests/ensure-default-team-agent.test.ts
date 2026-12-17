import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import {
  DEFAULT_SEEDED_AGENT_NAME,
  ensureDefaultAgentsOnAccessibleTeams,
  ensureDefaultTeamAgent,
} from "../src/utils/controllers/agents/ensureDefaultTeamAgent";

const OWNER = 985;
const MEMBER = 986;
const TEAM = "team-hypertask";
const BOARD_ID = 15;

type FakeMember = {
  projectId: number;
  userId: number;
  agentId: string | null;
  status: "Accepted" | "Invited";
};

type FakeState = {
  agents: Array<{
    id: string;
    userId: number;
    revokedAt: Date | null;
    archivedAt: Date | null;
    teamId: string;
  }>;
  boards: Array<{
    id: number;
    teamId: string | null;
    ownerId: number;
    members: FakeMember[];
  }>;
  teams?: Array<{
    id: string;
    ownerUserId?: number;
    acceptedMemberIds: number[];
  }>;
  members: Array<{ projectId: number; userId: number; agentId: string }>;
  creates: number;
  locks: string[];
  onLock?: () => void;
  onAgentFindFirst?: (teamId: string) => Promise<void> | void;
  agentLookups?: string[];
};

type Where = Record<string, unknown>;

function asRecord(value: unknown): Where | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Where)
    : null;
}

function collectOrBranches(where: Where): Where[] {
  const branches: Where[] = [];
  const direct = where.OR;
  if (Array.isArray(direct)) {
    for (const branch of direct) {
      const record = asRecord(branch);
      if (record) branches.push(record);
    }
  }
  const and = where.AND;
  if (Array.isArray(and)) {
    for (const part of and) {
      const record = asRecord(part);
      if (record) branches.push(...collectOrBranches(record));
    }
  } else {
    const record = asRecord(and);
    if (record) branches.push(...collectOrBranches(record));
  }
  return branches;
}

function requestedTeamId(where: Where): string | null {
  return typeof where.teamId === "string" ? where.teamId : null;
}

function agentLookupTeamId(where: Where): string | null {
  const some = asRecord(asRecord(where.members)?.some);
  const project = asRecord(some?.project);
  return typeof project?.teamId === "string" ? project.teamId : null;
}

function accessUserId(where: Where): number | null {
  for (const branch of collectOrBranches(where)) {
    if (typeof branch.ownerId === "number") return branch.ownerId;
    const memberFilter = asRecord(asRecord(branch.members)?.some);
    if (typeof memberFilter?.userId === "number") return memberFilter.userId;
    const google = asRecord(asRecord(branch.googleAccount)?.is);
    if (typeof google?.userId === "number") return google.userId;
  }
  return null;
}

function boardMatchesAccess(
  board: FakeState["boards"][number],
  where: Where,
  userId: number,
): boolean {
  const teamId = requestedTeamId(where);
  if (teamId && board.teamId !== teamId) return false;
  if (asRecord(where.teamId)?.not === null && !board.teamId) return false;

  return collectOrBranches(where).some((branch) => {
    if (branch.ownerId === userId) return board.ownerId === userId;
    const memberFilter = asRecord(asRecord(branch.members)?.some);
    if (!memberFilter) return false;
    if (memberFilter.userId !== userId || memberFilter.agentId !== null) {
      return false;
    }
    if (memberFilter.status !== "Accepted") return false;
    return board.members.some(
      (member) =>
        member.userId === userId &&
        member.agentId === null &&
        member.status === "Accepted",
    );
  });
}

function fakeDatabase(state: FakeState) {
  const agent = {
    findFirst: async ({ where }: { where: Where }) => {
      const teamId = agentLookupTeamId(where);
      if (teamId) {
        state.agentLookups ??= [];
        state.agentLookups.push(teamId);
        await state.onAgentFindFirst?.(teamId);
      }
      const match = state.agents.find(
        (row) =>
          row.userId === where.userId &&
          row.revokedAt === null &&
          row.archivedAt === null &&
          row.teamId === teamId,
      );
      return match ? { id: match.id } : null;
    },
    create: async ({
      data,
    }: {
      data: {
        displayName: string;
        userId: number;
        runtimeType: string;
        boardHomeTeamId?: string;
      };
    }) => {
      assert.equal(data.displayName, DEFAULT_SEEDED_AGENT_NAME);
      assert.equal(data.runtimeType, "NATIVE");
      const id = `agent-${state.creates + 1}`;
      state.creates += 1;
      state.agents.push({
        id,
        userId: data.userId,
        revokedAt: null,
        archivedAt: null,
        teamId: data.boardHomeTeamId ?? TEAM,
      });
      return { id };
    },
  };
  const project = {
    findFirst: async ({ where }: { where: Where }) => {
      const teamOnlyId = requestedTeamId(where);
      if (accessUserId(where) == null && teamOnlyId) {
        const board = state.boards.find((row) => row.teamId === teamOnlyId);
        return board ? { id: board.id } : null;
      }
      const anyMemberUserId = accessUserId(where);
      const requiresAccepted = collectOrBranches(where).some((branch) => {
        const memberFilter = asRecord(asRecord(branch.members)?.some);
        return memberFilter?.status === "Accepted";
      });
      if (anyMemberUserId != null && !requiresAccepted) {
        const teamId = requestedTeamId(where);
        const requiresTeam = asRecord(where.teamId)?.not === null;
        const board = state.boards.find((row) => {
          if (requiresTeam && !row.teamId) return false;
          if (teamId && row.teamId !== teamId) return false;
          if (row.ownerId === anyMemberUserId) return true;
          return row.members.some(
            (member) =>
              member.userId === anyMemberUserId && member.agentId === null,
          );
        });
        return board ? { id: board.id } : null;
      }
      const userId = accessUserId(where);
      if (userId == null) return null;
      const board = state.boards.find((row) =>
        boardMatchesAccess(row, where, userId),
      );
      return board ? { id: board.id } : null;
    },
    findMany: async ({ where }: { where: Where }) => {
      const userId = accessUserId(where);
      if (userId == null) return [];
      const requiresTeam = asRecord(where.teamId)?.not === null;
      if (requiresTeam) {
        return state.boards
          .filter(
            (row) =>
              Boolean(row.teamId) &&
              (row.ownerId === userId ||
                row.members.some(
                  (member) =>
                    member.userId === userId && member.agentId === null,
                )),
          )
          .map((board) => ({ teamId: board.teamId }));
      }
      return state.boards
        .filter((row) => boardMatchesAccess(row, where, userId))
        .map((board) => ({ teamId: board.teamId }));
    },
  };
  const teamCanAccess = (teamId: string, userId: number) => {
    const team = (state.teams ?? []).find((row) => row.id === teamId);
    if (team?.ownerUserId === userId) return true;
    if (team?.acceptedMemberIds.includes(userId)) return true;
    return state.boards.some(
      (board) =>
        board.teamId === teamId &&
        (board.ownerId === userId ||
          board.members.some(
            (member) => member.userId === userId && member.agentId === null,
          )),
    );
  };
  const team = {
    findFirst: async ({ where }: { where: Where }) => {
      const teamId = typeof where.id === "string" ? where.id : null;
      const userId = accessUserId(where);
      if (!teamId || userId == null) return null;
      return teamCanAccess(teamId, userId) ? { id: teamId } : null;
    },
    findMany: async ({ where }: { where: Where }) => {
      const userId = accessUserId(where);
      if (userId == null) return [];
      const knownIds = new Set([
        ...(state.teams ?? []).map((row) => row.id),
        ...state.boards
          .map((board) => board.teamId)
          .filter((id): id is string => Boolean(id)),
      ]);
      return [...knownIds]
        .filter((id) => teamCanAccess(id, userId))
        .map((id) => ({ id }));
    },
  };
  const member = {
    create: async ({
      data,
    }: {
      data: { projectId: number; userId: number; agentId: string };
    }) => {
      state.members.push(data);
      return data;
    },
  };
  const queryRaw = async (query: { values?: unknown[] } | unknown) => {
    const values = Array.isArray((query as { values?: unknown[] }).values)
      ? ((query as { values: unknown[] }).values as unknown[])
      : [];
    state.locks.push(String(values[0] ?? "lock"));
    state.onLock?.();
    return [{ lock_result: "t" }];
  };
  const tx = { agent, project, member, $queryRaw: queryRaw };
  const store = {
    agent,
    project,
    team,
    member,
    $queryRaw: queryRaw,
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
  };
  return store;
}

function ownedBoard(): FakeState["boards"][number] {
  return {
    id: BOARD_ID,
    teamId: TEAM,
    ownerId: OWNER,
    members: [],
  };
}

test("seeds a native Hyper AI agent on an empty team board", async () => {
  const state: FakeState = {
    agents: [],
    boards: [ownedBoard()],
    members: [],
    creates: 0,
    locks: [],
  };
  const result = await ensureDefaultTeamAgent(
    OWNER,
    TEAM,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.deepEqual(result, { id: "agent-1", created: true });
  assert.equal(state.creates, 1);
  assert.equal(state.locks.length, 1);
  assert.match(state.locks[0], new RegExp(`htpr-6512:${OWNER}:${TEAM}`));
  assert.deepEqual(state.members, [
    { projectId: BOARD_ID, userId: OWNER, agentId: "agent-1" },
  ]);
});

test("does not create a second agent when one is already live on the team", async () => {
  const state: FakeState = {
    agents: [
      {
        id: "existing",
        userId: OWNER,
        revokedAt: null,
        archivedAt: null,
        teamId: TEAM,
      },
    ],
    boards: [ownedBoard()],
    members: [],
    creates: 0,
    locks: [],
  };
  const result = await ensureDefaultTeamAgent(
    OWNER,
    TEAM,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.deepEqual(result, { id: "existing", created: false });
  assert.equal(state.creates, 0);
  assert.deepEqual(state.locks, []);
});

test("does not seed when the user has no board on that team", async () => {
  const state: FakeState = {
    agents: [],
    boards: [
      {
        id: 99,
        teamId: "other-team",
        ownerId: OWNER,
        members: [],
      },
    ],
    members: [],
    creates: 0,
    locks: [],
  };
  const result = await ensureDefaultTeamAgent(
    OWNER,
    TEAM,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.equal(result, null);
  assert.equal(state.creates, 0);
});

test("does not treat an unaccepted board membership as access", async () => {
  const state: FakeState = {
    agents: [],
    boards: [
      {
        id: BOARD_ID,
        teamId: TEAM,
        ownerId: MEMBER,
        members: [
          {
            projectId: BOARD_ID,
            userId: OWNER,
            agentId: null,
            status: "Invited",
          },
        ],
      },
    ],
    members: [],
    creates: 0,
    locks: [],
  };
  const result = await ensureDefaultTeamAgent(
    OWNER,
    TEAM,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.deepEqual(result, { id: "agent-1", created: true });
  assert.equal(state.creates, 1);
});

test("attaches to the caller's invited board, not another team board", async () => {
  const state: FakeState = {
    agents: [],
    boards: [
      {
        id: 99,
        teamId: TEAM,
        ownerId: MEMBER,
        members: [],
      },
      {
        id: BOARD_ID,
        teamId: TEAM,
        ownerId: MEMBER,
        members: [
          {
            projectId: BOARD_ID,
            userId: OWNER,
            agentId: null,
            status: "Invited",
          },
        ],
      },
    ],
    teams: [{ id: TEAM, ownerUserId: MEMBER, acceptedMemberIds: [] }],
    members: [],
    creates: 0,
    locks: [],
  };
  const result = await ensureDefaultTeamAgent(
    OWNER,
    TEAM,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.deepEqual(result, { id: "agent-1", created: true });
  assert.deepEqual(state.members, [
    { projectId: BOARD_ID, userId: OWNER, agentId: "agent-1" },
  ]);
});

test("does not attach to a board the caller cannot open", async () => {
  const state: FakeState = {
    agents: [],
    boards: [
      {
        id: BOARD_ID,
        teamId: TEAM,
        ownerId: MEMBER,
        members: [],
      },
    ],
    teams: [{ id: TEAM, ownerUserId: MEMBER, acceptedMemberIds: [OWNER] }],
    members: [],
    creates: 0,
    locks: [],
  };
  const result = await ensureDefaultTeamAgent(
    OWNER,
    TEAM,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.equal(result, null);
  assert.equal(state.creates, 0);
});

test("seeds when the caller is an accepted board member, not the owner", async () => {
  const state: FakeState = {
    agents: [],
    boards: [
      {
        id: BOARD_ID,
        teamId: TEAM,
        ownerId: MEMBER,
        members: [
          {
            projectId: BOARD_ID,
            userId: OWNER,
            agentId: null,
            status: "Accepted",
          },
        ],
      },
    ],
    members: [],
    creates: 0,
    locks: [],
  };
  const result = await ensureDefaultTeamAgent(
    OWNER,
    TEAM,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.deepEqual(result, { id: "agent-1", created: true });
  assert.equal(state.creates, 1);
});

test("rechecks after the seed lock so a concurrent create wins", async () => {
  const state: FakeState = {
    agents: [],
    boards: [ownedBoard()],
    members: [],
    creates: 0,
    locks: [],
    onLock: () => {
      state.agents.push({
        id: "winner",
        userId: OWNER,
        revokedAt: null,
        archivedAt: null,
        teamId: TEAM,
      });
    },
  };
  const result = await ensureDefaultTeamAgent(
    OWNER,
    TEAM,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.deepEqual(result, { id: "winner", created: false });
  assert.equal(state.creates, 0);
  assert.equal(state.locks.length, 1);
});

test("covers every accessible team that still has no live agent", async () => {
  const state: FakeState = {
    agents: [],
    boards: [ownedBoard()],
    members: [],
    creates: 0,
    locks: [],
  };
  const created = await ensureDefaultAgentsOnAccessibleTeams(
    OWNER,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.equal(created, 1);
});

test("covers a team the caller can use without an accepted board row", async () => {
  const state: FakeState = {
    agents: [],
    boards: [
      {
        id: BOARD_ID,
        teamId: TEAM,
        ownerId: MEMBER,
        members: [
          {
            projectId: BOARD_ID,
            userId: OWNER,
            agentId: null,
            status: "Invited",
          },
        ],
      },
    ],
    teams: [{ id: TEAM, ownerUserId: MEMBER, acceptedMemberIds: [] }],
    members: [],
    creates: 0,
    locks: [],
  };
  const created = await ensureDefaultAgentsOnAccessibleTeams(
    OWNER,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.equal(created, 1);
});


test("skips accessible teams that have no accessible normal board", async () => {
  const state: FakeState = {
    agents: [],
    boards: [],
    teams: [
      { id: "team-without-boards", ownerUserId: OWNER, acceptedMemberIds: [] },
    ],
    members: [],
    creates: 0,
    locks: [],
  };
  const created = await ensureDefaultAgentsOnAccessibleTeams(
    OWNER,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.equal(created, 0);
  assert.deepEqual(state.agentLookups ?? [], []);
  assert.deepEqual(state.locks, []);
});

test("seeds uncovered teams in parallel", async () => {
  const teamA = "team-a";
  const teamB = "team-b";
  const state: FakeState = {
    agents: [],
    boards: [
      { id: 1, teamId: teamA, ownerId: OWNER, members: [] },
      { id: 2, teamId: teamB, ownerId: OWNER, members: [] },
    ],
    members: [],
    creates: 0,
    locks: [],
  };
  let releaseB: (() => void) | undefined;
  const bStarted = new Promise<void>((resolve) => {
    releaseB = resolve;
  });
  let overlapped = false;
  state.onAgentFindFirst = async (teamId) => {
    if (teamId === teamA) {
      await Promise.race([
        bStarted.then(() => {
          overlapped = true;
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ]);
    } else if (teamId === teamB) {
      releaseB?.();
    }
  };
  const created = await ensureDefaultAgentsOnAccessibleTeams(
    OWNER,
    fakeDatabase(state) as unknown as PrismaClient,
  );
  assert.equal(created, 2);
  assert.equal(overlapped, true);
  assert.deepEqual([...new Set(state.agentLookups)].sort(), [teamA, teamB]);
});
