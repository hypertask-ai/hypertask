const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const agent = {
  id: "agent-1", displayName: "Agent One", visibility: "TEAM", photoURL: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"), revokedAt: null, archivedAt: null,
  permissions: null, runtimeType: "EXTERNAL", prompt: null, modelOptionId: null,
  heartbeatAt: null, byokApiKeys: [], members: [],
};
const expectedLastPostedAt = "2026-02-03T04:05:06.000Z";

function ownedHarness({ fence = null } = {}) {
  const calls = { raw: [], groupBy: 0, projectWhere: 0 };
  const prisma = {
    agent: { findMany: async () => [agent] },
    comment: {
      groupBy: async () => {
        calls.groupBy += 1;
        return [{ agentId: "agent-1", _max: { createdAt: new Date(expectedLastPostedAt) } }];
      },
    },
    $queryRaw: (strings, ...values) => {
      const sql = strings.join(" ? ");
      calls.raw.push({ sql, values });
      if (/FROM "Comment"/.test(sql)) {
        return Promise.resolve([{ agentId: "agent-1", createdAt: new Date(expectedLastPostedAt) }]);
      }
      return Promise.resolve([]);
    },
  };
  const route = loadModule("src/app/api/agents/owned/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/crossTeamContext": { crossTeamRequestFence: () => fence },
    "@/lib/flags": { ...stubFlags({}), isOwnerOrQaUserId: async () => false },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => false },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => { calls.projectWhere += 1; return { ownerId: 6 }; },
    },
    "@/lib/agents/working": { workingOnByAgent: async () => new Map() },
    "@/lib/agents/ownedSlugs": { ownedAgentSlugs: async () => new Map() },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null },
    "@/lib/aiAllowancePolicy": { aiAllowancePeriod: () => null, parseAllowanceTeamStamp: () => null },
    "@/app/api/ai/_lib/heartbeatExecution": { heartbeatAllowanceNoticeId: () => "notice" },
    "@/lib/nativeAgent/agentMessageEnvelope": { agentMessageMarker: () => "MARKER" },
    "@/lib/aiModelOptions": { getAiModelOptionById: () => null },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": { ensureDefaultAgentsOnAccessibleTeams: async () => 0 },
  });
  return { route, calls };
}

const request = () => new NextRequest("https://app.hypertask.ai/api/agents/owned");

test("HTPR-10497: owned agents GET runs the lateral top-1 comment query without groupBy", async () => {
  const harness = ownedHarness();
  const response = await harness.route.GET(request());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).agents[0].lastPostedAt, expectedLastPostedAt);
  assert.equal(harness.calls.groupBy, 0);
  const commentQuery = harness.calls.raw.find((call) => /FROM "Comment"/.test(call.sql));
  assert.match(commentQuery.sql, /CROSS JOIN LATERAL[\s\S]*ORDER BY c\."createdAt" DESC[\s\S]*LIMIT 1/);
  assert.match(commentQuery.sql, /p\."teamId" IS NOT NULL/);
  assert.deepEqual(commentQuery.values.slice(0, 2), [["agent-1"], 6]);
});

test("HTPR-10497: owned agents GET falls back to groupBy when the request is fenced", async () => {
  const harness = ownedHarness({ fence: { ownerId: 99 } });
  const response = await harness.route.GET(request());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).agents[0].lastPostedAt, expectedLastPostedAt);
  assert.equal(harness.calls.groupBy, 1);
  assert.equal(harness.calls.projectWhere, 2);
  assert.equal(harness.calls.raw.some((call) => /FROM "Comment"/.test(call.sql)), false);
});
