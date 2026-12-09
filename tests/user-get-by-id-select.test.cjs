const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const calls = [];
const loaded = loadModule("src/utils/controllers/users/getById.ts", {
  "@/lib/prisma": {
    default: {
      user: {
        findUnique: async (args) => {
          calls.push(args);
          return { id: 6 };
        },
      },
    },
  },
});
const getUserById = loaded.default ?? loaded;

test("the cookie-feeding user response keeps the fields cookie readers use", async () => {
  calls.length = 0;
  const response = await getUserById(6);
  assert.equal(response.status, 200);

  const { select } = calls[0];
  for (const field of [
    "id",
    "uid",
    "email",
    "displayName",
    "photoURL",
    "joinedAt",
    "accountId",
    "UserSettingId",
    "stripe_customer_id",
    "UserSetting",
  ]) {
    assert.equal(select[field], true, `${field} must stay in the response`);
  }
  assert.equal(select.mcpTokensRevokedAt, undefined);
});
