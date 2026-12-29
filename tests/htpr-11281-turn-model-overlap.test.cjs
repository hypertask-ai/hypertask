const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const preferences = { aiChat: "saved-choice" };
const defaultOption = { id: "default-option", modelKey: "default-option" };

function harness() {
  const started = [];
  const gates = {};
  const seen = {};
  const wait = (name) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    gates[name] = { resolve, reject };
    return (...args) => {
      started.push(name);
      seen[name] = args;
      return promise;
    };
  };
  const { loadTurnModel } = loadModule("src/lib/ai/chatStream/turnModel.ts", {
    "next/server": { NextResponse: { json: Response.json } },
    "@/lib/prisma": { default: {
      chatSession: { findFirst: async () => ({ agent: { runtimeType: "NATIVE" } }) },
      userSetting: { findUnique: wait("userSetting") },
    } },
    "@/lib/ai/htpr7038ModelReset": { ensureHtpr7038ModelReset: wait("reset") },
    "@/app/api/ai/_lib/planGate": {
      storePlanIdForProject: wait("plan"),
      haiku55ModelEnabled: wait("flag"),
      assertModelAllowedForPlan: async () => {},
    },
    "@/lib/ai/tools/helpers": { loadActingAgent: wait("agent") },
    "@/app/api/ai/_lib/chatTeamContext": {
      resolveChatTeamContext: async () => ({ teamId: "team-1", projectId: 15, aiProviderSettings: {} }),
      buildChatProviderContext: () => ({ planGateProjectId: 15, keyLookupContext: { trustedTeamId: "team-1" } }),
    },
    "@/app/api/ai/_lib/byokKeys": {
      getAiDefaultModelContext: async (...args) => {
        seen.defaultContext = args;
        return { hasByok: true, haikuDefaultEnabled: true };
      },
    },
    "@/lib/aiModelOptions": {
      preferredAiModelOption: defaultOption,
      getAiModelOptionById: () => undefined,
      getDefaultAiModelOptionForPlan: (...args) => {
        seen.defaultOption = args;
        return defaultOption;
      },
    },
    "@/lib/aiModelPreferences": {
      getAiModelPreferenceIds: (value) => ({ global: value?.aiChat, teamScoped: null }),
    },
    "@/lib/systemModelLadder": { isAiFeatureEnabled: () => true },
    "@/lib/aiProviders": {},
    "@/lib/nativeAgent/modelPin": { resolveAgentModelPin: ({ agentModelOptionId }) => agentModelOptionId },
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/tokenPassOrder": {},
    "@/app/api/ai/_lib/aiFunding": {},
    "@/app/api/ai/_lib/providerGate": {},
    "@/app/api/ai/_lib/autoModel": { isAutoRequest: () => false },
    "@/lib/ai/chatStream/errors": {
      reportHandledChatError: async () => {},
      errorMessage: (error) => error.message,
      createSseErrorResponse: (message) => ({ refused: message }),
    },
    "@/lib/ai/chatStream/models": {
      resolveModelSelection: (...args) => {
        seen.selection = args;
        throw new Error("selection reached");
      },
    },
  });
  const pending = loadTurnModel({ aiFeature: "aiChat", session_id: "session-1" }, { id: 7 });
  return { started, gates, seen, pending };
}

test("the four turn lookups start together and the saved choice still waits for its reset", async () => {
  const { started, gates, seen, pending } = harness();
  await tick();
  assert.deepEqual([...started].sort(), ["agent", "flag", "plan", "reset"]);
  assert.deepEqual(seen.plan, [undefined, "team-1"]);
  assert.deepEqual(seen.agent, ["session-1", 7]);
  assert.deepEqual(seen.flag, [7]);

  gates.reset.resolve("done");
  await tick();
  assert.equal(started.at(-1), "userSetting");
  assert.equal(started.length, 5);

  gates.flag.resolve(true);
  gates.agent.resolve({ id: "agent-1", modelOptionId: "agent-pin" });
  gates.plan.resolve("Pro");
  await tick();
  assert.equal(seen.selection, undefined);
  gates.userSetting.resolve({ aiModelPreferences: preferences });

  assert.deepEqual(await pending, { refused: "selection reached" });
  const [lookup, , plan] = seen.defaultContext;
  assert.deepEqual(lookup, { trustedTeamId: "team-1", agentId: "agent-1" });
  assert.equal(plan, "Pro");
  assert.deepEqual(seen.defaultOption.slice(0, 3), ["Pro", true, true]);
  assert.equal(seen.selection[2], "agent-pin");
  assert.equal(seen.selection[5], "saved-choice");
  assert.equal(seen.selection[7], true);
});

for (const failing of ["reset", "userSetting"]) {
  test(`a ${failing} failure is reported ahead of later lookups that failed first`, async () => {
    const { started, gates, pending } = harness();
    await tick();
    gates.flag.reject(new Error("flag failed"));
    gates.agent.reject(new Error("agent failed"));
    gates.plan.reject(new Error("plan failed"));
    await tick();
    if (failing === "userSetting") {
      gates.reset.resolve("done");
      await tick();
    }
    gates[failing].reject(new Error(`${failing} failed`));
    assert.deepEqual(await pending, { refused: `${failing} failed` });
    assert.equal(started.includes("userSetting"), failing === "userSetting");
  });
}

test("plan, agent and flag failures keep their original order", async () => {
  for (const [failures, expected] of [
    [["flag", "agent", "plan"], "plan failed"],
    [["flag", "agent"], "agent failed"],
    [["flag"], "flag failed"],
  ]) {
    const { gates, pending } = harness();
    await tick();
    for (const name of failures) gates[name].reject(new Error(`${name} failed`));
    gates.reset.resolve("done");
    gates.userSetting.resolve(null);
    gates.plan.resolve("Pro");
    gates.agent.resolve(null);
    gates.flag.resolve(true);
    assert.deepEqual(await pending, { refused: expected });
  }
});
