const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const photoURL = "https://example.com/new.png";

function loadProfilePicture(userPicture) {
  const calls = [];
  const record = (name, result) => async (query) => {
    calls.push([name, query]);
    return result;
  };
  const { updateUserProfilePicture } = loadModule("src/utils/controllers/users/provisionNewUser.ts", {
    "@prisma/client": { LogType: {}, Status: {} },
    "@/lib/prisma": {
      default: {
        user: { findFirst: record("findUser", { userPicture }), update: record("updateUser", { id: 7 }) },
        userPicture: { update: record("updatePicture", { id: "picture-1" }) },
      },
    },
    "@/lib/subscription": {},
    "../logs/createLog": { default: async () => {} },
    "./autoJoinByEmailDomain": { default: async () => {} },
  });
  return { updateUserProfilePicture, calls };
}

const pictureLookup = ["findUser", {
  relationLoadStrategy: "join",
  where: { id: 7 },
  select: { userPicture: { select: { photoSet: true } } },
}];

test("a set picture updates the picture row and reads back only its id", async () => {
  const { updateUserProfilePicture, calls } = loadProfilePicture({ photoSet: true });
  assert.equal(await updateUserProfilePicture(7, photoURL, "Ada"), undefined);
  assert.deepEqual(calls, [
    pictureLookup,
    ["updatePicture", { where: { userId: 7 }, data: { basePhotoURL: photoURL, displayName: "Ada" }, select: { id: true } }],
  ]);
});

test("an unset picture updates the user photo and reads back only its id", async () => {
  const { updateUserProfilePicture, calls } = loadProfilePicture({ photoSet: false });
  assert.equal(await updateUserProfilePicture(7, photoURL, "Ada"), undefined);
  assert.deepEqual(calls, [
    pictureLookup,
    ["updateUser", { where: { id: 7 }, data: { photoURL }, select: { id: true } }],
  ]);
});
