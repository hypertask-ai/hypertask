const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("adopting a guest board joins its team and returns the adopted workspace", async () => {
  const queries = [];
  const adoptions = [];
  const team = { id: "team-1", title: "Guest team" };
  const project = { id: 15, ownerId: 985, team };
  const { provisionFirstWorkspace } = loadModule("src/utils/controllers/users/provisionFirstWorkspace.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findFirst: async (query) => {
            queries.push(query);
            return project;
          },
        },
      },
    },
    "@/utils/controllers/demo/adoptGuestBoards": {
      adoptGuestBoards: async (...args) => {
        adoptions.push(args);
        return 1;
      },
    },
    "@/utils/controllers/users/completeOnboardingStep": {
      CompleteOnboardingFirstStepProvisioning: async () => assert.fail("an adopted board must not create another workspace"),
    },
  });

  assert.deepEqual(
    await provisionFirstWorkspace({ id: 985 }, "guest-session", "Team", "Board", "1-10", "Owner"),
    { Project: project, Team: team },
  );
  assert.deepEqual(adoptions, [["guest-session", 985]]);
  assert.deepEqual(queries, [
    {
      relationLoadStrategy: "join",
      where: { ownerId: 985, status: "Normal" },
      include: { team: true },
    },
  ]);
});

function loadProfilePicture(foundUser) {
  const queries = [];
  const updates = [];
  const { updateUserProfilePicture } = loadModule("src/utils/controllers/users/provisionNewUser.ts", {
    "@/lib/prisma": {
      default: {
        user: {
          findFirst: async (query) => {
            queries.push(query);
            return foundUser;
          },
          update: async (query) => updates.push(["user", query]),
        },
        userPicture: {
          update: async (query) => updates.push(["userPicture", query]),
        },
      },
    },
    "@/lib/flags": {},
    "@/lib/seatBillingLock": {},
    "../logs/createLog": { default: async () => assert.fail("a picture update must not write a signup log") },
    "./autoJoinByEmailDomain": { default: async () => assert.fail("a picture update must not join teams") },
  });
  return { updateUserProfilePicture, queries, updates };
}

const joinedPictureQuery = {
  relationLoadStrategy: "join",
  where: { id: 985 },
  select: { userPicture: { select: { photoSet: true } } },
};

test("a user with a set picture gets the joined picture row updated", async () => {
  const { updateUserProfilePicture, queries, updates } = loadProfilePicture({
    id: 985,
    userPicture: { photoSet: true },
  });

  await updateUserProfilePicture(985, "https://example.com/new.png", "Ada");

  assert.deepEqual(queries, [joinedPictureQuery]);
  assert.deepEqual(updates, [
    ["userPicture", { where: { userId: 985 }, data: { basePhotoURL: "https://example.com/new.png", displayName: "Ada" }, select: { id: true } }],
  ]);
});

for (const [label, userPicture] of [
  ["no picture row", null],
  ["an unset picture", { photoSet: false }],
]) {
  test(`a user with ${label} gets the user photo updated`, async () => {
    const { updateUserProfilePicture, queries, updates } = loadProfilePicture({ id: 985, userPicture });

    await updateUserProfilePicture(985, "https://example.com/new.png", "Ada");

    assert.deepEqual(queries, [joinedPictureQuery]);
    assert.deepEqual(updates, [
      ["user", { where: { id: 985 }, data: { photoURL: "https://example.com/new.png" }, select: { id: true } }],
    ]);
  });
}
