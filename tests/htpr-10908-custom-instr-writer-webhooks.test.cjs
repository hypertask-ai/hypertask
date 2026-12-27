const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("agent webhook read joins recent deliveries", async () => {
  const calls = [];
  const { manageAgentWebhook } = loadModule("src/lib/agentWebhooks/management.ts", {
    "@/lib/prisma": {
      default: {
        agent: { findFirst: async () => ({ id: "agent-1", userId: 6, displayName: "Bot" }) },
        agentWebhookSubscription: {
          findUnique: async (args) => {
            calls.push(args);
            return {
              id: "sub-1",
              agentId: "agent-1",
              url: "https://example.com/hook",
              active: true,
              events: ["task.assigned"],
              projectId: null,
              createdAt: new Date("2026-01-01T00:00:00Z"),
              updatedAt: new Date("2026-01-01T00:00:00Z"),
              deliveries: [],
            };
          },
        },
      },
    },
    "@/lib/agentWebhooks/url": { validateAgentWebhookUrl: async () => ({ ok: true }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/agents/agentScope": { assertAgentScope: async () => {} },
    "@/lib/agentWebhooks/secret": { encryptWebhookSecret: (v) => v, decryptWebhookSecret: (v) => v },
    "@/lib/db/advisoryLock": { withAdvisoryLock: async (_k, fn) => fn({}) },
  });

  const result = await manageAgentWebhook({ action: "get", agentId: "agent-1", userId: 6 });
  assert.equal(result.subscription.id, "sub-1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relationLoadStrategy, "join");
});

test("workspace webhook creation joins its project relation", async () => {
  const calls = [];
  const tx = {
    $executeRaw: async () => 1,
    project: { findFirst: async () => ({ id: 15, teamId: "team-1" }) },
    webhookSubscription: {
      count: async () => 0,
      create: async (args) => {
        calls.push(args);
        return {
          id: "wh-1",
          teamId: "team-1",
          projectId: 15,
          url: "https://example.com/hook",
          events: ["task.created"],
          active: true,
          createdAt: new Date("2026-01-01T00:00:00Z"),
          updatedAt: new Date("2026-01-01T00:00:00Z"),
          lastDeliveredAt: null,
          lastStatus: null,
          lastError: null,
          project: { id: 15, title: "Board", name: "board" },
          createdBy: { displayName: "Owner" },
        };
      },
    },
  };
  const { createWorkspaceWebhook } = loadModule("src/lib/mcp/webhooks/workspaceManagement.ts", {
    "@prisma/client": { Prisma: { sql: (parts, ...vals) => ({ parts, vals }) } },
    "@/lib/prisma": {
      default: {
        team: { findFirst: async () => ({ id: "team-1", googleAccount: { userId: 6 }, members: [] }) },
        $transaction: async (fn) => fn(tx),
      },
    },
    "@/lib/agentWebhooks/url": { validateAgentWebhookUrl: async () => ({ ok: true }) },
    "@/lib/agentWebhooks/secret": { encryptWebhookSecret: (v) => v },
    "@/lib/db/advisoryLock": { withAdvisoryLock: async (_k, fn) => fn(tx) },
    "@/lib/mcp/webhooks/signing": { signWebhookPayload: () => "sig" },
    "@/lib/mcp/webhooks/url": { validateWebhookUrl: async () => ({ ok: true }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });

  const result = await createWorkspaceWebhook({
    userId: 6,
    teamId: "team-1",
    projectId: 15,
    url: "https://example.com/hook",
    events: ["task.created"],
  });
  assert.equal(result.endpoint.id, "wh-1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relationLoadStrategy, "join");
});
