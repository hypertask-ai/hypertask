const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const route = loadModule("src/app/api/ai-chat/update-session/route.ts", {
  "next/headers": {
    cookies: async () => ({ get: () => undefined }),
  },
  "next/server": {
    NextResponse: {
      json: (body, init = {}) => ({ status: init.status ?? 200, body }),
    },
  },
  "@/lib/auth/currentUser": {
    loadCurrentUser: async () => ({ userId: 7, user: { id: 7 } }),
  },
  "@/lib/api/rateLimit": {
    checkRestRateLimit: async () => null,
  },
  "@/utils/edgeHelpers": {
    isValidUser: () => ({ isValid: false, user: null }),
  },
  "@/lib/agents/chatContentScope": {
    chatAudienceWhere: () => ({}),
  },
  "@/lib/prisma": {
    default: {
      aiChatSession: {
        findFirst: async () => null,
      },
    },
  },
});

test("ai-chat update-session rejects malformed JSON with HTTP 400", async () => {
  const req = {
    headers: new Headers(),
    json: async () => {
      throw new SyntaxError("Unexpected end of JSON input");
    },
  };
  const res = await route.POST(req);
  assert.equal(res.status, 400);
});

test("ai-chat update-session rejects empty sessionId or non-string title with HTTP 400", async () => {
  const req = {
    headers: new Headers(),
    json: async () => ({ sessionId: "", title: 123 }),
  };
  const res = await route.POST(req);
  assert.equal(res.status, 400);
});
