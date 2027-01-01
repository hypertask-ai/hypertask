const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const person = { id: 42, email: "person@example.com", displayName: "Person", photoURL: null };
const owner = { id: 6, email: "owner@example.com", displayName: "Owner", photoURL: null };
const people = [person, owner];

function loadFixture({ slackEmail, emailConfirmed = true, createError }) {
  const creates = [];
  const verified = ({ id, email }) => ({ id, email, emailVerified: true, UserSetting: null });
  const { resolveSlackActor } = loadModule("src/lib/slack/userLink.ts", {
    "@/lib/prisma": {
      default: {
        slackInstall: {
          findUnique: async () => ({
            id: "install-a",
            encryptedBotToken: "cipher",
            slackTeamId: "T1",
            teamId: "team-a",
            team: { aiProviderSettings: {} },
            userLinks: [],
          }),
          findFirst: async () => ({ id: "install-a" }),
        },
        team: {
          findUnique: async () => ({
            googleAccount: { userId: owner.id },
            members: [{ user: verified(person) }],
          }),
        },
        user: {
          findUnique: async ({ where }) => verified(people.find(({ id }) => id === where.id)),
        },
        slackUserLink: {
          create: async (query) => {
            creates.push(query);
            if (createError) throw createError;
            return { user: people.find(({ id }) => id === query.data.userId) };
          },
        },
      },
    },
    "@/lib/crypto/byokCipher": { decryptSecret: () => "test-bot-token" },
    "@/lib/redis": { getRedis: async () => ({ get: async () => null }) },
    "@/lib/slack/api": {
      callSlackApi: async () => ({
        ok: true,
        user: { is_email_confirmed: emailConfirmed, profile: { email: slackEmail } },
      }),
    },
  });
  return { creates, resolve: () => resolveSlackActor("T1", "U1") };
}

for (const [role, user] of [["member", person], ["owner", owner]]) {
  test(`linking a team ${role} loads the linked user with a join`, async () => {
    const { creates, resolve } = loadFixture({ slackEmail: user.email });

    const actor = await resolve();

    assert.deepEqual(actor.user, user);
    assert.deepEqual(creates, [
      {
        relationLoadStrategy: "join",
        data: { installId: "install-a", slackUserId: "U1", userId: user.id },
        select: { user: { select: { id: true, displayName: true, email: true, photoURL: true } } },
      },
    ]);
  });
}

test("an unconfirmed Slack email creates no link", async () => {
  const { creates, resolve } = loadFixture({ slackEmail: person.email, emailConfirmed: false });

  assert.equal(await resolve(), null);
  assert.equal(creates.length, 0);
});

test("an unexpected link failure still reaches the caller", async () => {
  const createError = new Error("database unavailable");
  const { resolve } = loadFixture({ slackEmail: person.email, createError });

  await assert.rejects(resolve(), createError);
});
