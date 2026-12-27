const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

const SENSITIVE_USER_FIELDS = [
  "email",
  "uid",
  "stripe_customer_id",
  "accountId",
  "mcpTokensRevokedAt",
  "UserSettingId",
];

const RELATIONS = new Set(["task", "user", "project"]);

function shareRow(overrides = {}) {
  return {
    id: "share-10311",
    projectId: 15,
    userId: 7,
    shareType: "Domain",
    expired: false,
    expiredAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
    task: { uniqueIndex: 10311, status: "Normal", ...(overrides.task || {}) },
    user: {
      id: 7,
      displayName: "Share Owner",
      email: "owner@example.test",
      uid: "uid_owner_10311",
      stripe_customer_id: "cus_owner_10311",
      accountId: "acct_owner_10311",
      mcpTokensRevokedAt: new Date("2026-01-02T00:00:00Z"),
      UserSettingId: 42,
    },
  };
}

function pick(source, selection) {
  const result = {};
  for (const [key, value] of Object.entries(selection)) {
    if (!value) continue;
    const raw = source[key];
    if (value === true) result[key] = raw;
    else if (value && typeof value === "object") {
      const nested = value.select || value.include || value;
      result[key] = raw == null ? raw : pick(raw, nested);
    }
  }
  return result;
}

function project(row, args) {
  if (args.select) return pick(row, args.select);
  const result = {};
  for (const [key, value] of Object.entries(row)) {
    if (!RELATIONS.has(key)) {
      result[key] = value;
      continue;
    }
    const include = args.include && args.include[key];
    if (!include) continue;
    result[key] = include === true ? value : include.select ? pick(value, include.select) : value;
  }
  return result;
}

function isShareLinkLive(share, now = new Date()) {
  return !share.expired && !(share.expiredAt && share.expiredAt <= now) && share.task.status !== "Deleted";
}

function controllerHarness(row, { projectRow = null, prismaError = null } = {}) {
  const calls = { shares: [], projects: [], additions: [] };
  const prisma = {
    user: { findUnique: async () => ({ id: 985 }) },
    taskSharing: {
      findFirst: async (args) => {
        calls.shares.push(args);
        if (prismaError) throw prismaError;
        return row ? project(row, args) : null;
      },
    },
    project: {
      findFirst: async (args) => {
        calls.projects.push(args);
        return projectRow;
      },
    },
  };
  const { default: membersShare } = loadModule("src/utils/controllers/members/share.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/tasks/getSharedTask": { isShareLinkLive },
    "./addExistingUserToProject": {
      addExistingUserToProject: async (...args) => {
        calls.additions.push(args);
        return { ok: true, outcome: "added" };
      },
    },
  });
  return { membersShare, calls };
}

function loadHandler(membersShare) {
  return callAppRoute(loadModule("src/app/api/members/share/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985 }) },
    "@/utils/controllers/members/share": { default: membersShare },
  }));
}

async function post(handler, body) {
  const res = {
    statusCode: null,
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
  await handler({ method: "POST", headers: {}, body }, res);
  return { code: res.statusCode, json: res.body };
}

test("HTPR-10311: a non-member Domain share is refused with no task or user details", async () => {
  const row = shareRow({ shareType: "Domain" });
  const { membersShare } = controllerHarness(row, { projectRow: null });
  const result = await membersShare(985, row.id);
  assert.deepEqual(result, {
    status: 403,
    json: { message: "Forbidden", allowShare: false },
  });
  assert.equal(result.json.taskShared, undefined);
  assert.equal(result.json.allowShare, false);
  const serialized = JSON.stringify(result);
  for (const leak of ["taskShared", "projectId", "uniqueIndex", ...SENSITIVE_USER_FIELDS, "owner@example.test"]) {
    assert.equal(serialized.includes(leak), false, `response leaked ${leak}`);
  }
});

test("HTPR-10311: POST /api/members/share forwards the 403 and leaks nothing", async () => {
  const row = shareRow({ shareType: "Domain" });
  const { membersShare } = controllerHarness(row, { projectRow: null });
  const response = await post(loadHandler(membersShare), { shareId: row.id });
  assert.equal(response.code, 403);
  assert.deepEqual(response.json, { message: "Forbidden", allowShare: false });
  const serialized = JSON.stringify(response);
  for (const leak of ["taskShared", "projectId", "uniqueIndex", ...SENSITIVE_USER_FIELDS, "owner@example.test"]) {
    assert.equal(serialized.includes(leak), false, `response leaked ${leak}`);
  }
});

for (const shareType of ["Domain", "Anyone"]) {
  test(`HTPR-10311: an allowed ${shareType} share returns no sensitive User fields`, async () => {
    const row = shareRow({ shareType });
    const { membersShare } = controllerHarness(row, {
      projectRow: shareType === "Domain" ? { id: 15 } : null,
    });
    const result = await membersShare(985, row.id);
    assert.equal(result.status, 200);
    assert.equal(result.json.allowShare, true);
    assert.equal(result.json.taskShared.projectId, 15);
    assert.equal(result.json.taskShared.task.uniqueIndex, 10311);
    assert.equal("user" in result.json.taskShared, false);
    const serialized = JSON.stringify(result);
    for (const field of SENSITIVE_USER_FIELDS) {
      assert.equal(field in result.json.taskShared, false, `taskShared contains ${field}`);
      assert.equal(serialized.includes(field), false, `response leaked ${field}`);
    }
    assert.equal(serialized.includes("owner@example.test"), false);
    assert.equal(serialized.includes("cus_owner_10311"), false);
  });
}

test("HTPR-10311: POST /api/members/share forwards the allowed status and sanitized taskShared", async () => {
  const row = shareRow({ shareType: "Domain" });
  const { membersShare } = controllerHarness(row, { projectRow: { id: 15 } });
  const response = await post(loadHandler(membersShare), { shareId: row.id });
  assert.equal(response.code, 200);
  assert.equal(response.json.allowShare, true);
  assert.equal("user" in response.json.taskShared, false);
  const serialized = JSON.stringify(response);
  for (const field of SENSITIVE_USER_FIELDS) {
    assert.equal(serialized.includes(field), false, `response leaked ${field}`);
  }
});

test("HTPR-10311: controller failures return a generic message without the error text", async () => {
  const row = shareRow();
  const { membersShare } = controllerHarness(row, {
    prismaError: new Error("secret database detail"),
  });
  const result = await membersShare(985, row.id);
  assert.deepEqual(result, {
    status: 500,
    json: { message: "Internal server error" },
  });
  assert.equal(JSON.stringify(result).includes("secret database detail"), false);
});

test("HTPR-10311: route failures return 500 with a generic message", async () => {
  const response = await post(
    loadHandler(async () => {
      throw new Error("secret controller detail");
    }),
    { shareId: "share-10311" },
  );
  assert.equal(response.code, 500);
  assert.deepEqual(response.json, { message: "Internal server error" });
  assert.equal(JSON.stringify(response).includes("secret controller detail"), false);
});
