const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");

const user = { id: 985 };
const url = "https://fixture.invalid/api/ai-chat/update-session";

function fixture({ existing = true, signedIn = true, raw } = {}) {
  const calls = [];
  const record = (name, args, result) => {
    calls.push([name, args]);
    return result;
  };
  const prisma = {
    chatSession: {
      findFirst: async (args) => record("findFirst", args, existing ? { id: "session-1" } : null),
      update: async (args) =>
        record("update", args, { id: "session-1", userId: 985, title: args.data.title }),
    },
  };
  const route = load("src/app/api/ai-chat/update-session/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/auth/currentUser": {
      loadCurrentUser: async () => (signedIn ? { userId: 985, user } : null),
    },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/prisma": { default: prisma },
    "@/utils/edgeHelpers": {
      isValidUser: () => (signedIn ? { isValid: true, user } : { isValid: false, user: null }),
    },
    "@/lib/agents/chatContentScope": { chatAudienceWhere: () => ({ AND: [] }) },
  });
  const post = async (body) => {
    const request = new NextRequest(url, {
      method: "POST",
      headers: {
        cookie: `nookies_user=${encodeURIComponent(JSON.stringify(user))}`,
        "content-type": "application/json",
      },
      body: raw === undefined ? JSON.stringify(body) : raw,
    });
    let reads = 0;
    const parseBody = request.json.bind(request);
    request.json = async () => {
      reads += 1;
      return parseBody();
    };
    const response = await route.POST(request);
    return { status: response.status, body: await response.json(), reads };
  };
  return { post, calls };
}

test("a rename writes the trimmed title to the caller's own session", async () => {
  const f = fixture();
  const result = await f.post({ sessionId: "session-1", title: "  Sprint planning  " });

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    success: true,
    session: { id: "session-1", userId: 985, title: "Sprint planning" },
  });
  const lookup = f.calls.find(([name]) => name === "findFirst");
  assert.equal(lookup[1].where.id, "session-1");
  assert.equal(lookup[1].where.userId, 985);
  const write = f.calls.find(([name]) => name === "update");
  assert.deepEqual(write[1].where, { id: "session-1" });
  assert.equal(write[1].data.title, "Sprint planning");
});

test("a rename without a usable session id or title is rejected before any database work", async () => {
  const cases = [
    [{ title: "Renamed" }, "sessionId required"],
    [{ sessionId: "", title: "Renamed" }, "sessionId required"],
    [{ sessionId: "   ", title: "Renamed" }, "sessionId required"],
    [{ sessionId: 7, title: "Renamed" }, "sessionId required"],
    [{ sessionId: "session-1" }, "title required"],
    [{ sessionId: "session-1", title: "" }, "title required"],
    [{ sessionId: "session-1", title: "  " }, "title required"],
    [{ sessionId: "session-1", title: 7 }, "title required"],
    [{}, "sessionId required"],
  ];

  for (const [body, error] of cases) {
    const f = fixture();
    const result = await f.post(body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.deepEqual(result.body, { success: false, error }, JSON.stringify(body));
    assert.deepEqual(f.calls, [], JSON.stringify(body));
  }
});

test("a body that is not valid JSON is rejected with 400 and read once", async () => {
  for (const raw of ["", "{"]) {
    const f = fixture({ raw });
    const result = await f.post(undefined);
    assert.equal(result.status, 400, raw);
    assert.deepEqual(result.body, { success: false, error: "Invalid JSON" }, raw);
    assert.equal(result.reads, 1, raw);
    assert.deepEqual(f.calls, [], raw);
  }
});

test("a body that is not a JSON object is rejected with 400", async () => {
  for (const raw of ["null", "[]", '"text"', "true", "false", "1"]) {
    const f = fixture({ raw });
    const result = await f.post(undefined);
    assert.equal(result.status, 400, raw);
    assert.deepEqual(
      result.body,
      { success: false, error: "Request body must be a JSON object" },
      raw,
    );
    assert.deepEqual(f.calls, [], raw);
  }
});

test("a rename for a session the caller cannot see answers 404 and writes nothing", async () => {
  const f = fixture({ existing: false });
  const result = await f.post({ sessionId: "session-9", title: "Renamed" });

  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { success: false, error: "Session not found" });
  assert.deepEqual(
    f.calls.map(([name]) => name),
    ["findFirst"],
  );
});

test("an unsigned caller is refused before the body is read", async () => {
  const f = fixture({ signedIn: false });
  const result = await f.post({ sessionId: "session-1", title: "Renamed" });

  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { error: "Unauthorized" });
  assert.equal(result.reads, 0);
  assert.deepEqual(f.calls, []);
});
