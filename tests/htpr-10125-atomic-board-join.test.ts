import assert from "node:assert/strict";
import test from "node:test";

import { activationHarness } from "./helpers/activation-harness";

const HTPR_10125_ATOMIC_BOARD_JOIN_FLAG = "htpr-10125-atomic-board-join";

type Row = Record<string, any>;

function applyRow(row: Row | undefined, data: Row) {
  if (!row) return row;
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object" && "decrement" in value) row[key] = (row[key] ?? 0) - value.decrement;
    else if (value && typeof value === "object" && "push" in value) row[key] = [...(row[key] ?? []), value.push];
    else row[key] = value;
  }
  return row;
}

function setup(flagOn = true) {
  const h = activationHarness();
  const state = { seats: 0, syncs: 0, teamMembers: 0 };
  const flagChecks: string[] = [];
  const project = h.projects.get(15);
  project.ownerId = 789;
  project.title = "Board";
  project.team = { id: "team", title: "Team", googleAccountId: "ga", googleAccount: { userId: 789 }, stripe_customer_id: "cus_1", subscriptionPlan: [] };
  for (const id of [234, 235]) {
    h.users.set(id, { id, uid: `uid_${id}`, email: `user${id}@example.test`, displayName: `User ${id}` });
  }
  h.prisma.invite.update = async ({ where, data }: Row) => applyRow(h.invites.find((row: Row) => row.id === where.id), data);
  h.prisma.team.update = async ({ data }: Row) => {
    state.seats += data.totalSeats?.increment ?? 0;
    return { title: "Team", totalSeats: state.seats };
  };
  h.prisma.team.updateMany = async ({ data }: Row) => {
    state.seats += data.totalSeats?.increment ?? 0;
    return { count: 1 };
  };
  h.prisma.team.findUnique = async () => ({ id: "team", title: "Team", googleAccountId: "ga", googleAccount: { userId: 789 } });
  h.mocks["@/lib/teamMembership"].ensureTeamMembership = async () => {
    state.teamMembers += 1;
    return { created: true, member: { user: { displayName: "Team User" } } };
  };
  let lockTail = Promise.resolve();
  h.mocks["@/lib/syncSeatBilling"].mutateAndSyncSeatBilling = async (_teamId: string, mutate: any) => {
    const previous = lockTail;
    let release!: () => void;
    lockTail = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      const mutation = await mutate(() => {});
      if (mutation.sync) state.syncs += 1;
      return { value: mutation?.value, billing: "OK" };
    } finally {
      release();
    }
  };
  h.mocks["@/lib/flags"].isFeatureEnabled = async (key: string) => {
    flagChecks.push(key);
    return flagOn && key === HTPR_10125_ATOMIC_BOARD_JOIN_FLAG;
  };
  const invite = (over: Row = {}) =>
    h.invites.push({ id: "inv", key: "inv", userId: 789, projectId: 15, project, expired: false, uses: 1, emails: [], ...over });
  const team = (already: boolean) => {
    h.prisma.member_Team.findFirst = async () => (already ? { status: "Accepted" } : null);
    h.prisma.member_Team.findUnique = async () => ({ status: already ? "Accepted" : null });
  };
  const openTeam = () => {
    const joinedUsers = new Set<number>();
    h.prisma.member_Team.findFirst = async ({ where }: Row) => (joinedUsers.has(where.userId) ? { status: "Accepted" } : null);
    h.prisma.member_Team.findUnique = async ({ where }: Row) => ({ status: joinedUsers.has(where.userId_teamId.userId) ? "Accepted" : null });
    h.mocks["@/lib/teamMembership"].ensureTeamMembership = async ({ userId }: Row) => {
      const created = !joinedUsers.has(userId);
      joinedUsers.add(userId);
      if (created) state.teamMembers += 1;
      return { created, member: { user: { displayName: "Team User" } } };
    };
  };
  const accept = () => h.load("src/utils/controllers/members/invite.ts").default;
  return { h, state, flagChecks, invite, team, openTeam, accept };
}

test("htpr-10125 a single-use invite cannot be redeemed twice and never goes negative", async () => {
  const { h, state, invite, openTeam, accept } = setup();
  openTeam();
  invite({ uses: 1 });
  const stale = { ...h.invites[0] };
  h.prisma.invite.findFirst = async ({ where }: Row) => {
    if (where.expired === false) return { ...stale };
    return h.invites.find((row: Row) => row.id === where.id && (where.projectId === undefined || row.projectId === where.projectId)) ?? null;
  };
  const joiner = accept();
  const results = await Promise.all([joiner(234, 15, "inv"), joiner(235, 15, "inv")]);
  await h.drain();

  assert.deepEqual(results.map((result) => result.status).sort(), [101, 200]);
  assert.equal(h.members.length, 1);
  assert.equal(state.teamMembers, 1);
  assert.equal(state.seats, 1);
  assert.ok(state.syncs <= 1);
  assert.equal(h.invites[0].uses, 0);
  assert.equal(h.invites[0].expired, true);
});

test("htpr-10125 a failed board member creation rolls back the invite use and never syncs seats", async () => {
  const { h, state, invite, team, accept } = setup();
  team(true);
  invite({ uses: 1 });
  const transaction = h.prisma.$transaction;
  h.prisma.$transaction = async (callback: any) => {
    const snapshot = structuredClone({ invites: h.invites, members: h.members, seats: state.seats });
    try {
      return await transaction(callback);
    } catch (error) {
      h.invites.splice(0, h.invites.length, ...snapshot.invites);
      h.members.splice(0, h.members.length, ...snapshot.members);
      state.seats = snapshot.seats;
      throw error;
    }
  };
  h.prisma.member.create = async () => { throw new Error("member create failed"); };
  const result = await accept()(234, 15, "inv");
  await h.drain();

  assert.equal(result.status, 500);
  assert.equal(h.invites[0].uses, 1);
  assert.equal(h.invites[0].expired, false);
  assert.equal(h.members.length, 0);
  assert.equal(state.seats, 0);
  assert.equal(state.syncs, 0);
});

test("htpr-10125 a Free team without a saved customer id still adds the team seat and board member", async () => {
  const { h, state, invite, openTeam, accept } = setup();
  h.projects.get(15).team.stripe_customer_id = null;
  openTeam();
  invite({ uses: 1 });
  const result = await accept()(234, 15, "inv");
  await h.drain();

  assert.equal(result.status, 200);
  assert.equal(result.json.member?.userId, 234);
  assert.equal(state.teamMembers, 1);
  assert.equal(state.seats, 1);
  assert.equal(state.syncs, 0);
  assert.equal(h.invites[0].uses, 0);
});

test("htpr-10125 an unlimited public link stays redeemable and never expires", async () => {
  const { h, invite, team, accept } = setup();
  team(true);
  invite({ id: "pub", key: "pub", uses: -1 });
  const joiner = accept();

  assert.equal((await joiner(234, 15, "pub")).status, 200);
  assert.equal((await joiner(235, 15, "pub")).status, 200);
  await h.drain();

  assert.equal(h.members.length, 2);
  assert.equal(h.invites[0].uses, -3);
  assert.equal(h.invites[0].expired, false);
});

test("htpr-10125 with the flag off the legacy redemption path still joins", async () => {
  const { h, flagChecks, invite, team, accept } = setup(false);
  team(true);
  invite({ uses: 1 });
  const result = await accept()(234, 15, "inv");
  await h.drain();

  assert.equal(result.status, 200);
  assert.equal(h.members.length, 1);
  assert.equal(h.invites[0].uses, 0);
  assert.ok(flagChecks.every((key) => key === HTPR_10125_ATOMIC_BOARD_JOIN_FLAG));
});
