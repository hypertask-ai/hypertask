import { agentIdSchema, userIdSchema } from "../src/lib/identity";
import assert from "node:assert/strict";
import test from "node:test";

import {
  archiveOwnedAgent,
  launchOwnedAgent,
  renameOwnedAgent,
  type AgentLifecycleDatabase,
  type AgentLifecycleDeps,
  type AgentLifecycleRow,
} from "../src/lib/mcp/agents/lifecycle";
import type { TeamId } from "../src/lib/ids";
import type { AgentTokenTeamScope } from "../src/lib/mcp/auth";

type FakeState = {
  row: AgentLifecycleRow | null;
  ownerEmail: string | null;
  updateManyCount: number;
  mintCalls: number;
  clearCalls: number;
  loseTransition?: boolean;
  mintedTeamScopes?: Array<AgentTokenTeamScope | undefined>;
  resolveTeamScope?: AgentLifecycleDeps["resolveTeamScope"];
};

function fakeCredentialFields(token: string | null) {
  return token
    ? { mcpTokenHash: `hash:${token}`, mcpTokenJti: `jti:${token}` }
    : { mcpTokenHash: null, mcpTokenJti: null };
}

function agentRow(overrides: Partial<AgentLifecycleRow> = {}): AgentLifecycleRow {
  return {
    id: agentIdSchema.parse("agent-1"),
    displayName: "Board Maintainer",
    photoURL: null,
    revokedAt: new Date("2026-08-01T00:00:00.000Z"),
    archivedAt: null,
    runtimeType: "EXTERNAL",
    mcpTokenHash: null,
    mcpTokenJti: null,
    credentialTeamId: null,
    credentialTeamAccessBinding: null,
    ...overrides,
  };
}

function fakeSetup(state: FakeState) {
  const database = {
    agent: {
      findFirst: async ({ where }: any) =>
        state.row && state.row.id === where.id ? { ...state.row } : null,
      updateManyAndReturn: async ({ where, data }: any) => {
        if (state.loseTransition) return [];
        if (!state.row || state.row.id !== where.id || where.userId !== 6) {
          return [];
        }
        if (data.revokedAt !== undefined) {
          if (state.row.revokedAt === null) return [];
          state.row = {
            ...state.row,
            revokedAt: data.revokedAt,
            mcpTokenHash: data.mcpTokenHash,
            mcpTokenJti: data.mcpTokenJti,
            credentialTeamId: data.credentialTeamId,
            credentialTeamAccessBinding: data.credentialTeamAccessBinding,
          };
        } else {
          state.row = { ...state.row, ...data };
        }
        state.updateManyCount += 1;
        return [{ ...state.row }];
      },
      update: async ({ data }: any) => {
        state.row = { ...(state.row as AgentLifecycleRow), ...data };
        return { ...(state.row as AgentLifecycleRow) };
      },
    },
    user: {
      findUnique: async () =>
        state.ownerEmail ? { email: state.ownerEmail } : null,
    },
  } as unknown as AgentLifecycleDatabase;

  const deps: AgentLifecycleDeps = {
    mintToken: (userId, email, agentId, teamScope) => {
      state.mintCalls += 1;
      state.mintedTeamScopes?.push(teamScope);
      return `token-${userId}-${email}-${agentId}`;
    },
    clearRuntime: async () => {
      state.clearCalls += 1;
    },
    credentialFields: fakeCredentialFields,
    resolveTeamScope: state.resolveTeamScope,
  };

  return { database, deps };
}

test("launching a disabled external agent switches it on and reveals one token", async () => {
  const state: FakeState = {
    row: agentRow(),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database, deps } = fakeSetup(state);

  const result = await launchOwnedAgent(database, deps, userIdSchema.parse(6), agentIdSchema.parse("agent-1"));

  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.alreadyRunning, false);
  assert.equal(result.agent.revokedAt, null);
  assert.equal(result.token, "token-6-valentin@example.com-agent-1");
  assert.deepEqual(state.row && {
    mcpTokenHash: state.row.mcpTokenHash,
    mcpTokenJti: state.row.mcpTokenJti,
  }, fakeCredentialFields(result.token));
  assert.equal(state.clearCalls, 1);
  assert.equal(state.mintCalls, 1);
});

test("launching a native agent switches it on without minting a credential", async () => {
  const state: FakeState = {
    row: agentRow({ runtimeType: "NATIVE" }),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database, deps } = fakeSetup(state);

  const result = await launchOwnedAgent(database, deps, userIdSchema.parse(6), agentIdSchema.parse("agent-1"));

  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.token, null);
  assert.equal(state.mintCalls, 0);
  assert.equal(state.row?.revokedAt, null);
});

test("launching an already running agent changes nothing", async () => {
  const state: FakeState = {
    row: agentRow({ revokedAt: null, ...fakeCredentialFields("existing-token") }),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database, deps } = fakeSetup(state);

  const result = await launchOwnedAgent(database, deps, userIdSchema.parse(6), agentIdSchema.parse("agent-1"));

  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.alreadyRunning, true);
  assert.equal(result.token, null);
  assert.equal(state.mintCalls, 0);
  assert.equal(state.updateManyCount, 0);
  assert.deepEqual(state.row && {
    mcpTokenHash: state.row.mcpTokenHash,
    mcpTokenJti: state.row.mcpTokenJti,
  }, fakeCredentialFields("existing-token"));
});

test("losing the enable race reveals no token", async () => {
  const state: FakeState = {
    row: agentRow(),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
    loseTransition: true,
  };
  const { database, deps } = fakeSetup(state);

  const result = await launchOwnedAgent(database, deps, userIdSchema.parse(6), agentIdSchema.parse("agent-1"));

  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.token, null);
  assert.equal(result.alreadyRunning, true);
});

test("launching an agent the caller does not own is not found", async () => {
  const state: FakeState = {
    row: agentRow(),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database, deps } = fakeSetup(state);

  const result = await launchOwnedAgent(database, deps, userIdSchema.parse(6), agentIdSchema.parse("someone-elses"));

  assert.equal(result.status, "not_found");
  assert.equal(state.mintCalls, 0);
});

test("a runtime snapshot failure leaves the agent off and mints nothing", async () => {
  const state: FakeState = {
    row: agentRow(),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database } = fakeSetup(state);
  const deps = {
    mintToken: () => "token-after-snapshot-failure",
    clearRuntime: async () => {
      throw new Error("redis down");
    },
    credentialFields: fakeCredentialFields,
  };

  const result = await launchOwnedAgent(database, deps, userIdSchema.parse(6), agentIdSchema.parse("agent-1"));

  assert.equal(result.status, "runtime_invalidation_failed");
  assert.equal(state.mintCalls, 0);
  assert.equal(state.updateManyCount, 0);
});

test("archiving hides an agent without switching it off", async () => {
  const revokedAt = null;
  const state: FakeState = {
    row: agentRow({ revokedAt, ...fakeCredentialFields("live-token") }),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database } = fakeSetup(state);

  const archived = await archiveOwnedAgent(database, userIdSchema.parse(6), agentIdSchema.parse("agent-1"), true);
  assert.equal(archived.status, "ok");
  if (archived.status !== "ok") return;
  assert.notEqual(archived.agent.archivedAt, null);
  assert.equal(archived.agent.revokedAt, null);
  assert.equal(
    archived.agent.mcpTokenHash,
    fakeCredentialFields("live-token").mcpTokenHash,
  );

  const restored = await archiveOwnedAgent(database, userIdSchema.parse(6), agentIdSchema.parse("agent-1"), false);
  assert.equal(restored.status, "ok");
  if (restored.status !== "ok") return;
  assert.equal(restored.agent.archivedAt, null);
});

test("archiving an agent the caller does not own is not found", async () => {
  const state: FakeState = {
    row: agentRow(),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database } = fakeSetup(state);

  const result = await archiveOwnedAgent(database, userIdSchema.parse(6), agentIdSchema.parse("someone-elses"), true);
  assert.equal(result.status, "not_found");
});

test("renaming an owned agent updates its display name", async () => {
  const state: FakeState = {
    row: agentRow(),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database } = fakeSetup(state);

  const result = await renameOwnedAgent(
    database,
    userIdSchema.parse(6),
    agentIdSchema.parse("agent-1"),
    "Release Helper"
  );

  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.agent.displayName, "Release Helper");
  assert.equal(state.row?.displayName, "Release Helper");
  assert.equal(result.agent.revokedAt?.toISOString(), "2026-08-01T00:00:00.000Z");
});

test("renaming an agent the caller does not own is not found", async () => {
  const state: FakeState = {
    row: agentRow(),
    ownerEmail: "valentin@example.com",
    updateManyCount: 0,
    mintCalls: 0,
    clearCalls: 0,
  };
  const { database } = fakeSetup(state);

  const result = await renameOwnedAgent(
    database,
    userIdSchema.parse(6),
    agentIdSchema.parse("someone-elses"),
    "Release Helper"
  );

  assert.equal(result.status, "not_found");
  assert.equal(state.row?.displayName, "Board Maintainer");
});

test("launching a revoked team-locked agent preserves saved team scope and rejects invalid or incomplete grants", async () => {
  const scope = { teamId: "team-a" as TeamId, accessBinding: "owner:acct-a:3" };
  const okState: FakeState = { row: agentRow({ credentialTeamId: scope.teamId, credentialTeamAccessBinding: scope.accessBinding }), ownerEmail: "valentin@example.com", updateManyCount: 0, mintCalls: 0, clearCalls: 0, mintedTeamScopes: [], resolveTeamScope: async () => scope };
  const okSetup = fakeSetup(okState);
  const ok = await launchOwnedAgent(okSetup.database, okSetup.deps, userIdSchema.parse(6), agentIdSchema.parse("agent-1"));
  assert.equal(ok.status, "ok");
  assert.deepEqual(okState.mintedTeamScopes, [scope]);
  assert.equal(okState.row?.credentialTeamId, scope.teamId);
  assert.equal(okState.row?.credentialTeamAccessBinding, scope.accessBinding);

  for (const scenario of [
    { row: agentRow({ credentialTeamId: "team-a", credentialTeamAccessBinding: "owner:acct-a:3" }), resolveTeamScope: async () => { throw new Error("revoked"); } },
    { row: agentRow({ credentialTeamId: "team-a", credentialTeamAccessBinding: null }) },
  ]) {
    const state: FakeState = { row: scenario.row, ownerEmail: "valentin@example.com", updateManyCount: 0, mintCalls: 0, clearCalls: 0, mintedTeamScopes: [], resolveTeamScope: scenario.resolveTeamScope };
    const { database, deps } = fakeSetup(state);
    const result = await launchOwnedAgent(database, deps, userIdSchema.parse(6), agentIdSchema.parse("agent-1"));
    assert.equal(result.status, "invalid_team_grant");
    assert.equal(state.mintCalls, 0);
    assert.equal(state.clearCalls, 0);
    assert.equal(state.updateManyCount, 0);
    assert.equal(state.row?.credentialTeamId, "team-a");
    assert.notEqual(state.row?.revokedAt, null);
  }
});
