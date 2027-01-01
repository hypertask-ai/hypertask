const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 7;
const OLD_PHOTO = "https://example.com/old.png";
const NEW_PHOTO = "https://example.com/new.png";

function setup(existingUser = { displayName: "Ada", photoURL: OLD_PHOTO }) {
  const calls = [];
  const savedUser = { id: USER_ID, displayName: "Saved", photoURL: NEW_PHOTO };
  const record = (name, result) => async (args) => {
    calls.push([name, args]);
    return result;
  };
  const tx = {
    userPicture: { upsert: record("picture-upsert", { id: "picture-1" }) },
    user: { update: record("user-update", savedUser) },
  };
  const database = {
    user: { findUnique: async () => existingUser },
    $transaction: async (run) => run(tx),
  };
  const { updateOwnProfile } = loadModule("src/utils/controllers/users/updateOwnProfile.ts", {
    "@/lib/prisma": { default: database },
  });
  return { calls, savedUser, updateOwnProfile };
}

const expectedCalls = ({ update, create, data }) => [
  ["picture-upsert", {
    where: { userId: USER_ID },
    update,
    create: { userId: USER_ID, ...create },
    select: { id: true },
  }],
  ["user-update", {
    where: { id: USER_ID },
    data,
    select: { id: true, displayName: true, photoURL: true },
  }],
];

test("changing the photo returns only the picture id and keeps the original profile as its base", async () => {
  const { calls, savedUser, updateOwnProfile } = setup();
  assert.deepEqual(await updateOwnProfile(USER_ID, { photoURL: NEW_PHOTO }), savedUser);
  assert.deepEqual(calls, expectedCalls({
    update: { photoSet: true },
    create: { photoSet: true, basePhotoURL: OLD_PHOTO, nameSet: false, displayName: "Ada" },
    data: { photoURL: NEW_PHOTO },
  }));
});

test("changing the name returns only the picture id and leaves the photo alone", async () => {
  const { calls, savedUser, updateOwnProfile } = setup();
  assert.deepEqual(await updateOwnProfile(USER_ID, { displayName: " Grace " }), savedUser);
  assert.deepEqual(calls, expectedCalls({
    update: { nameSet: true },
    create: { photoSet: false, basePhotoURL: OLD_PHOTO, nameSet: true, displayName: "Ada" },
    data: { displayName: "Grace" },
  }));
});

test("a profile without a name or photo uses the submitted values as its base", async () => {
  const { calls, updateOwnProfile } = setup({ displayName: null, photoURL: null });
  await updateOwnProfile(USER_ID, { displayName: "Grace", photoURL: NEW_PHOTO });
  assert.deepEqual(calls, expectedCalls({
    update: { photoSet: true, nameSet: true },
    create: { photoSet: true, basePhotoURL: NEW_PHOTO, nameSet: true, displayName: "Grace" },
    data: { photoURL: NEW_PHOTO, displayName: "Grace" },
  }));
});

test("a missing user triggers no writes", async () => {
  const { calls, updateOwnProfile } = setup(null);
  assert.equal(await updateOwnProfile(USER_ID, { displayName: "Grace" }), null);
  assert.deepEqual(calls, []);
});
