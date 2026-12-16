const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { load } = require("./task-route-loader.cjs");

const { createToolContext } = load("src/lib/ai/tools/context.ts", {
  "@/lib/mcp/agents/create": {}, "@/lib/mcp/agents/revoke": {},
  "@/lib/ai/bulkConfirmation": {}, "@/lib/ai/tools/metadata": {}, "@/lib/ai/tools/helpers": {},
  "./taskAssignees": { createTaskAssigneeMutation: () => ({}) },
});

const args = [{ id: 985 }, {}, () => {}, () => {}];
const options = {
  actingAgentId: "agent",
  recordToolStart: () => {},
  heartbeatTurn: {
    version: 1, executionId: "heartbeat", agentId: "agent",
    claimedAt: "2026-12-04T00:00:00Z", scanWatermark: "2026-12-03T00:00:00Z", previousHeartbeatAt: null,
  },
  abortSignal: new AbortController().signal,
  inlineAgentImagesEnabled: true,
  teamScope: { teamId: "team-a", accessBinding: "owner:account-a:0" },
  skillDraftsEnabled: true,
  ticketRows: { executions: [], setGroups() {} },
  docsRoutingEnabled: true,
  teamSettingsChatEnabled: true,
};

function parameters(file, name) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  let found;
  (function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    if (!found) ts.forEachChild(node, visit);
  })(source);
  return found.parameters.map((parameter) => parameter.name.getText(source));
}

test("buildTools and createToolContext take four inputs and one named options object", () => {
  const contextParams = parameters(path.join(__dirname, "../src/lib/ai/tools/context.ts"), "createToolContext");
  const buildParams = parameters(path.join(__dirname, "../src/lib/ai/tools/index.ts"), "buildTools");
  assert.deepEqual(contextParams, ["user", "body", "send", "recordToolExecution", "options"]);
  assert.deepEqual(buildParams, ["user", "body", "send", "recordToolExecution", "options"]);
});

test("tool context preserves defaults and gives each call its own ticket rows sink", () => {
  const context = createToolContext(...args);
  assert.equal(context.user, args[0]);
  assert.equal(context.body, args[1]);
  assert.equal(context.send, args[2]);
  assert.equal(context.recordToolExecution, args[3]);
  assert.equal(context.actingAgentId, null);
  assert.equal(context.teamScope, null);
  assert.equal(context.recordToolStart, undefined);
  assert.equal(context.heartbeatTurn, undefined);
  assert.equal(context.abortSignal, undefined);
  assert.equal(context.inlineAgentImagesEnabled, false);
  assert.equal(context.skillDraftsEnabled, false);
  assert.equal(context.docsRoutingEnabled, false);
  assert.equal(context.teamSettingsChatEnabled, false);
  assert.deepEqual(context.ticketRows.executions, []);
  assert.equal(context.ticketRows.setGroups({ version: 1, groups: [] }), undefined);
  const other = createToolContext(...args, {});
  assert.notEqual(other.ticketRows, context.ticketRows);
  assert.notEqual(other.ticketRows.executions, context.ticketRows.executions);
});

test("omitting any named feature flag leaves every other tool context option in place", () => {
  for (const omitted of [undefined, "inlineAgentImagesEnabled", "skillDraftsEnabled", "docsRoutingEnabled", "teamSettingsChatEnabled"]) {
    const supplied = { ...options };
    if (omitted) delete supplied[omitted];
    const context = createToolContext(...args, supplied);
    for (const [key, value] of Object.entries(options)) {
      assert.equal(context[key], key === omitted ? false : value, `${omitted}: ${key}`);
    }
  }
});

test("actingAgentId without teamScope still throws", () => {
  assert.throws(() => createToolContext(...args, { actingAgentId: "agent" }), /Agent team scope is unavailable/);
});

test("buildTools forwards named options and preserves execution tracking and agent identity", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/lib/ai/tools/index.ts"), "utf8");
  const contexts = [];
  const tracked = [];
  const mocks = {};
  for (const match of source.matchAll(/import \{ (create\w+) \} from "(\.\/[^\"]+)";/g)) {
    mocks[match[2]] = { [match[1]]: (context) => {
      contexts.push(context);
      return new Proxy({}, { get: (_target, key) => ({ name: key }) });
    } };
  }
  mocks["./context"] = { createToolContext };
  mocks["@/lib/ai/tools/execution"] = { trackToolSetExecutions: (...inputs) => {
    tracked.push(inputs);
    return inputs[0];
  } };
  const { buildTools } = load("src/lib/ai/tools/index.ts", mocks);
  const catalog = buildTools(...args, options);
  assert.equal(Object.isSealed(catalog), true);
  assert.ok(contexts.length > 0);
  for (const context of contexts) {
    for (const [key, value] of Object.entries(options)) {
      assert.equal(context[key], value, key);
    }
  }
  assert.deepEqual(tracked, [[catalog, args[3], options.recordToolStart, { agentId: "agent", userId: 985 }]]);

  const humanCatalog = buildTools(...args);
  assert.equal(Object.isSealed(humanCatalog), true);
  assert.deepEqual(Object.keys(humanCatalog), Object.keys(catalog));
  assert.deepEqual(tracked[1], [humanCatalog, args[3], undefined, null]);
});
