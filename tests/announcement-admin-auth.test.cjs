const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");


function loadTypeScript(relativePath, stubs = {}) {
  return loadModule(relativePath, new Proxy(stubs, {
    get(target, request) {
      if (target[request] instanceof Error) throw target[request];
      return target[request];
    },
  }));
}

function responseRecorder() {
  const result = { status: null, body: null, ended: false, headers: {} };
  const response = {
    status(status) {
      result.status = status;
      return response;
    },
    json(body) {
      result.body = body;
      return response;
    },
    end() {
      result.ended = true;
      return response;
    },
    setHeader(name, value) {
      result.headers[name] = value;
      return response;
    },
  };
  return { response, result };
}

function loadAuth(verifyIdToken) {
  return loadTypeScript("src/lib/admin/requireAnnouncementAdmin.ts", {
    "@/lib/firebase-admin": {
      getAuth: () => ({ verifyIdToken }),
    },
  });
}

async function authorize(requireAnnouncementAdmin, authorization) {
  const { response, result } = responseRecorder();
  const allowed = await requireAnnouncementAdmin(
    { headers: authorization ? { authorization } : {} },
    response,
  );
  return { allowed, result };
}

test("announcement admin auth rejects missing and invalid Firebase credentials", async () => {
  const verified = [];
  const { requireAnnouncementAdmin } = loadAuth(async (token, checkRevoked) => {
    verified.push([token, checkRevoked]);
    throw new Error("invalid token");
  });

  assert.deepEqual(await authorize(requireAnnouncementAdmin), {
    allowed: false,
    result: {
      status: 401,
      body: { error: "Unauthorized" },
      ended: false,
      headers: {},
    },
  });
  assert.deepEqual(
    await authorize(requireAnnouncementAdmin, "Bearer invalid-firebase-token"),
    {
      allowed: false,
      result: {
        status: 401,
        body: { error: "Unauthorized" },
        ended: false,
        headers: {},
      },
    },
  );
  assert.deepEqual(verified, [["invalid-firebase-token", true]]);
});

test("announcement admin auth requires a strict Boolean admin custom claim", async () => {
  const { requireAnnouncementAdmin } = loadAuth(async () => ({
    uid: "ordinary-user",
    admin: "true",
  }));

  assert.deepEqual(
    await authorize(requireAnnouncementAdmin, "Bearer signed-user-token"),
    {
      allowed: false,
      result: {
        status: 403,
        body: { error: "Forbidden" },
        ended: false,
        headers: {},
      },
    },
  );
});

test("announcement admin auth accepts a non-revoked Firebase admin token", async () => {
  const verified = [];
  const { requireAnnouncementAdmin } = loadAuth(async (token, checkRevoked) => {
    verified.push([token, checkRevoked]);
    return { uid: "admin-user", admin: true };
  });

  assert.deepEqual(
    await authorize(requireAnnouncementAdmin, "Bearer signed-admin-token"),
    {
      allowed: true,
      result: { status: null, body: null, ended: false, headers: {} },
    },
  );
  assert.deepEqual(verified, [["signed-admin-token", true]]);
});

test("announcement admin auth preserves the configured owner CLI credential", async () => {
  const previousSecret = process.env.ANNOUNCEMENTS_SECRET_KEY;
  process.env.ANNOUNCEMENTS_SECRET_KEY = "test-only-owner-secret";
  let firebaseCalls = 0;

  try {
    const { requireAnnouncementAdmin } = loadAuth(async () => {
      firebaseCalls += 1;
      throw new Error("owner secret must not reach Firebase");
    });

    assert.deepEqual(
      await authorize(
        requireAnnouncementAdmin,
        "Bearer test-only-owner-secret",
      ),
      {
        allowed: true,
        result: { status: null, body: null, ended: false, headers: {} },
      },
    );
    assert.equal(firebaseCalls, 0);
  } finally {
    if (previousSecret === undefined) {
      delete process.env.ANNOUNCEMENTS_SECRET_KEY;
    } else {
      process.env.ANNOUNCEMENTS_SECRET_KEY = previousSecret;
    }
  }
});

function loadGetRoute(authorizeAdmin, findMany) {
  let reads = 0;
  const handler = loadTypeScript(
    "src/app/api/admin/announcements/getAnnouncements/route.ts",
    {
      "@/lib/admin/requireAnnouncementAdmin": {
        announcementAdminDenial: authorizeAdmin,
      },
      "@/lib/prisma": {
        __esModule: true,
        default: {
          announcments: {
            findMany: async (...args) => {
              reads += 1;
              return findMany(...args);
            },
          },
        },
      },
    },
  );
  return { handler, getReads: () => reads };
}

async function callGet(handler, method = "GET", headers = { authorization: "Bearer test-token" }) {
  const { response, result } = responseRecorder();
  const reply = await handler[method](new Request("https://example.invalid/", { method, headers }));
  if (reply.headers.has("allow")) response.setHeader("Allow", reply.headers.get("allow"));
  response.status(reply.status).json(await reply.json());
  return result;
}

test("announcement listing authorizes before reads and limits its method", async () => {
  const denied = loadGetRoute(async () => ({ status: 403, error: "Forbidden" }), async () => []);
  assert.equal((await callGet(denied.handler)).status, 403);
  assert.equal((await callGet(denied.handler, "GET", {})).status, 401);
  assert.equal(denied.getReads(), 0);

  let authCalls = 0;
  const method = loadGetRoute(
    async () => {
      authCalls += 1;
      return null;
    },
    async () => [],
  );
  for (const verb of ["HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const result = await callGet(method.handler, verb);
    assert.equal(result.status, 405);
    assert.deepEqual(result.headers, { Allow: "GET" });
  }
  assert.equal(authCalls, 0);
  assert.equal(method.getReads(), 0);
});

test("announcement listing returns admin data and sanitizes database failures", async () => {
  const announcements = [{ id: 1, body: { title: "Update" } }];
  const allowed = loadGetRoute(async () => null, async () => announcements);
  assert.deepEqual(await callGet(allowed.handler), {
    status: 200,
    body: announcements,
    ended: false,
    headers: {},
  });

  const failed = loadGetRoute(async () => null, async () => {
    throw new Error("private database details");
  });
  assert.deepEqual(await callGet(failed.handler), {
    status: 500,
    body: { error: "Internal server error" },
    ended: false,
    headers: {},
  });
});

function loadPostRoute(
  authorizeAdmin,
  createdAnnouncement = { id: 9, isWelcome: false },
) {
  const writes = [];
  const prismaStub = {
    __esModule: true,
    default: {
      announcments: {
        create: async (write) => {
          writes.push(["create", write]);
          return createdAnnouncement;
        },
      },
      user: {
        findMany: async () => [],
      },
      userAnnouncement: {
        createMany: async (write) => {
          writes.push(["recipients", write]);
          return { count: write.data.length };
        },
      },
    },
  };
  const { createAnnouncement } = loadTypeScript(
    "src/utils/controllers/announcements/createAnnouncement.ts",
    {
      "@/lib/prisma": prismaStub,
      "@/lib/announcements/fanout": loadTypeScript(
        "src/lib/announcements/fanout.ts",
      ),
    },
  );
  const handler = callAppRoute(loadTypeScript("src/app/api/admin/postAnnouncement/route.ts", {
    "@/lib/admin/requireAnnouncementAdmin": {
      announcementAdminDenial: async () => (await authorizeAdmin()) ? null : { status: 401, error: "Unauthorized" },
    },
    "@/lib/auth/getSessionUser": {},
    "@/lib/prisma": prismaStub,
    "@/utils/controllers/announcements/createAnnouncement": {
      createAnnouncement,
    },
  }));
  return { handler, writes };
}

async function callPost(
  handler,
  method = "POST",
  jsonBody = { title: "Security test" },
) {
  const { response, result } = responseRecorder();
  await handler(
    {
      method,
      headers: {},
      query: {},
      body: { jsonBody },
    },
    response,
  );
  return result;
}

test("announcement creation checks admin authorization before database writes", async () => {
  const authCalls = [];
  const denied = loadPostRoute(async () => {
    authCalls.push("denied");
    return false;
  });

  assert.equal((await callPost(denied.handler)).status, 401);
  assert.deepEqual(authCalls, ["denied"]);
  assert.deepEqual(denied.writes, []);

  const allowed = loadPostRoute(async () => true);
  assert.equal((await callPost(allowed.handler)).status, 200);
  assert.deepEqual(allowed.writes, [
    [
      "create",
      {
        data: {
          body: { title: "Security test" },
          isWelcome: false,
        },
      },
    ],
  ]);
});

test("welcome announcement creation writes only its intended recipients after authorization", async () => {
  const welcome = loadPostRoute(async () => true, {
    id: 10,
    isWelcome: true,
  });
  const jsonBody = { title: "Welcome", newUserMark: true };

  assert.equal((await callPost(welcome.handler, "POST", jsonBody)).status, 200);
  assert.deepEqual(welcome.writes, [
    ["create", { data: { body: jsonBody, isWelcome: true } }],
    [
      "recipients",
      {
        data: [1, 4, 6, 46, 193].map((userId) => ({
          userId,
          announcementId: 10,
        })),
        skipDuplicates: true,
      },
    ],
  ]);
});

test("announcement creation rejects unsupported methods before authorization or writes", async () => {
  let authCalls = 0;
  const { handler, writes } = loadPostRoute(async () => {
    authCalls += 1;
    return true;
  });

  const result = await callPost(handler, "GET");

  assert.equal(result.status, 405);
  assert.equal(result.headers.allow, "POST");
  assert.equal(authCalls, 0);
  assert.deepEqual(writes, []);
});

test("announcement creation permits CORS preflight without authorization or writes", async () => {
  let authCalls = 0;
  const { handler, writes } = loadPostRoute(async () => {
    authCalls += 1;
    return true;
  });

  const result = await callPost(handler, "OPTIONS");

  assert.equal(result.status, 200);
  assert.equal(result.body, undefined);
  assert.equal(authCalls, 0);
  assert.deepEqual(writes, []);
});

function loadUpdateRoute(authorizeAdmin) {
  const writes = [];
  const corsOptions = [];
  const handler = loadTypeScript(
    "src/pages/api/admin/announcements/updateAnnouncement.ts",
    {
      "@/lib/admin/requireAnnouncementAdmin": {
        requireAnnouncementAdmin: authorizeAdmin,
      },
      "nextjs-cors": {
        __esModule: true,
        default: async (_req, _res, options) => corsOptions.push(options),
      },
      "@/lib/prisma": {
        __esModule: true,
        default: {
          announcments: {
            update: async (write) => {
              writes.push(["update", write]);
              return { id: write.where.id };
            },
            deleteMany: async (write) => {
              writes.push(["delete-announcement", write]);
              return { count: 1 };
            },
          },
          userAnnouncement: {
            updateMany: async (write) => {
              writes.push(["reset-read-state", write]);
              return { count: 2 };
            },
            deleteMany: async (write) => {
              writes.push(["delete-recipients", write]);
              return { count: 2 };
            },
          },
        },
      },
    },
  ).default;
  return { handler, writes, corsOptions };
}

async function callUpdate(handler, method) {
  const { response, result } = responseRecorder();
  await handler(
    {
      method,
      headers: {},
      query: { announcementId: "17" },
      body: {
        announcementId: 17,
        jsonBody: { title: "Updated security test" },
      },
    },
    response,
  );
  return result;
}

test("announcement update and deletion authorize before every database mutation", async () => {
  const denied = loadUpdateRoute(async () => false);
  await callUpdate(denied.handler, "POST");
  await callUpdate(denied.handler, "DELETE");
  assert.deepEqual(denied.writes, []);

  const update = loadUpdateRoute(async () => true);
  assert.equal((await callUpdate(update.handler, "POST")).status, 200);
  assert.deepEqual(update.writes, [
    [
      "update",
      {
        where: { id: 17 },
        data: { body: { title: "Updated security test" } },
      },
    ],
    [
      "reset-read-state",
      { where: { announcementId: 17 }, data: { readAt: null } },
    ],
  ]);

  const deletion = loadUpdateRoute(async () => true);
  assert.equal((await callUpdate(deletion.handler, "DELETE")).status, 200);
  assert.deepEqual(deletion.writes, [
    ["delete-recipients", { where: { announcementId: 17 } }],
    ["delete-announcement", { where: { id: 17 } }],
  ]);
});

test("announcement update rejects unsupported methods before authorization or writes", async () => {
  let authCalls = 0;
  const { handler, writes } = loadUpdateRoute(async () => {
    authCalls += 1;
    return true;
  });

  const result = await callUpdate(handler, "PUT");

  assert.equal(result.status, 405);
  assert.deepEqual(result.headers, { Allow: "POST, DELETE" });
  assert.equal(authCalls, 0);
  assert.deepEqual(writes, []);
});

test("announcement update permits CORS preflight without authorization or writes", async () => {
  let authCalls = 0;
  const { handler, writes, corsOptions } = loadUpdateRoute(async () => {
    authCalls += 1;
    return true;
  });

  const result = await callUpdate(handler, "OPTIONS");

  assert.equal(result.status, 200);
  assert.equal(result.ended, true);
  assert.deepEqual(corsOptions.map(({ methods, preflightContinue }) => ({
    methods,
    preflightContinue,
  })), [{ methods: ["POST", "DELETE"], preflightContinue: true }]);
  assert.equal(authCalls, 0);
  assert.deepEqual(writes, []);
});

test("HTPR-7126: announcement admin auth works when Firebase Admin cannot load", async () => {
  const previousSecret = process.env.ANNOUNCEMENTS_SECRET_KEY;
  process.env.ANNOUNCEMENTS_SECRET_KEY = "test-only-owner-secret";
  const brokenFirebase = new Error("firebase-admin failed to load");

  try {
    const { requireAnnouncementAdmin } = loadTypeScript(
      "src/lib/admin/requireAnnouncementAdmin.ts",
      { "@/lib/firebase-admin": brokenFirebase },
    );

    const missing = await authorize(requireAnnouncementAdmin);
    assert.equal(missing.allowed, false);
    assert.equal(missing.result.status, 401);

    const owner = await authorize(requireAnnouncementAdmin, "Bearer test-only-owner-secret");
    assert.equal(owner.allowed, true);

    const firebaseToken = await authorize(requireAnnouncementAdmin, "Bearer some-firebase-token");
    assert.equal(firebaseToken.allowed, false);
    assert.equal(firebaseToken.result.status, 401);
  } finally {
    if (previousSecret === undefined) {
      delete process.env.ANNOUNCEMENTS_SECRET_KEY;
    } else {
      process.env.ANNOUNCEMENTS_SECRET_KEY = previousSecret;
    }
  }
});
