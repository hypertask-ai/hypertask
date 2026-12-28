const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule, asPagesHandler } = require("./helpers/loadModule.cjs");

let setup;
const stubs = new Map([
  [
    "@/lib/auth/getSessionUser",
    { getSessionUser: async () => setup.session },
  ],
  [
    "@/lib/prisma",
    {
      default: {
        project: {
          findMany: async () => {
            if (setup.projectError) throw setup.projectError;
            return setup.projectIds.map((id) => ({ id }));
          },
        },
      },
    },
  ],
  [
    "@/utils/controllers/projects/getAllIncludes",
    { projectContentAccessWhere: (userId) => ({ ownerId: userId }) },
  ],
  [
    "@/utils/controllers/search/document",
    {
      turbopufferGetDocuments: async (...args) => setup.onSearch(...args),
    },
  ],
  [
    "@/lib/flags",
    {
      isFeatureEnabled: async (key) => false,
    },
  ],
]);
const handler = asPagesHandler(loadModule(
  "src/app/api/search/document/route.ts",
  Object.fromEntries(stubs),
));

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

async function call({
  session,
  accessibleProjectIds = [],
  body,
  onSearch = () => ({ status: 200 }),
  projectError,
}) {
  setup = {
    session,
    projectIds: accessibleProjectIds,
    onSearch,
    projectError,
  };
  const res = response();
  await handler({ method: "POST", body, headers: {} }, res);
  return res;
}

test("document search requires an authenticated user", async () => {
  const res = await call({
    session: null,
    body: { projectIds: [15], searchQuery: "release" },
  });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, "SESSION_REQUIRED");
});

test("document search rejects inaccessible projects", async () => {
  const res = await call({
    session: { userId: 6 },
    accessibleProjectIds: [15],
    body: { projectIds: [15, 16], searchQuery: "release" },
  });
  assert.equal(res.statusCode, 403);
});

test("document search passes normalized accessible project ids", async () => {
  let searchArgs;
  const res = await call({
    session: { userId: 6 },
    accessibleProjectIds: [15],
    body: {
      projectIds: [15, 15, "16"],
      searchQuery: "  release  ",
      archive: "Normal",
    },
    onSearch: (...args) => {
      searchArgs = args;
      return { status: 200 };
    },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(searchArgs.slice(0, 3), ["release", [15], "Normal"]);
  assert.equal(searchArgs[3].contextProjectId, undefined);
  assert.equal(typeof searchArgs[3].applyRelevanceCut, "boolean");
});

test("document search forwards a context board for the ranker to validate", async () => {
  let searchArgs;
  const res = await call({
    session: { userId: 6 },
    accessibleProjectIds: [15],
    body: {
      projectIds: [15],
      searchQuery: "inbox icon",
      contextProjectId: 339,
    },
    onSearch: (...args) => {
      searchArgs = args;
      return { status: 200 };
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(searchArgs[3].contextProjectId, 339);
  assert.equal(searchArgs[3].applyRelevanceCut, true);
});

test("document search always enables the relevance cut", async () => {
  let searchArgs;
  const res = await call({
    session: { userId: 6 },
    accessibleProjectIds: [15],
    body: {
      projectIds: [15],
      searchQuery: "inbox icon",
    },
    onSearch: (...args) => {
      searchArgs = args;
      return { status: 200 };
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(searchArgs[3].applyRelevanceCut, true);
});

test("document search reports access lookup failures as server errors", async () => {
  const res = await call({
    session: { userId: 6 },
    body: { projectIds: [15], searchQuery: "release" },
    projectError: new Error("database unavailable"),
  });
  assert.equal(res.statusCode, 500);
});
