const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const stubs = { "@/lib/prisma": { default: {} } };
for (const name of ["@vercel/functions", "@/lib/realtime/server", "@/lib/mcp/tasks/resolveTask", "@/lib/cycles",
  "@/lib/pullRequests/taskPullRequests", "@/lib/flags", "@/utils/controllers/projects/getAllIncludes",
  "@/utils/controllers/notifications/visibleInboxScope", "@/lib/tasks/redactWaitingActivities",
  "@/utils/controllers/tasks/attachAgentStatus"]) stubs[name] = {};
const cache = new Map();
const helpers = loadModule("src/utils/controllers/taskDetail/loadHelpers.ts", stubs, { cache });
const controller = loadModule("src/utils/controllers/taskDetail/load.ts", stubs, { cache });
for (const [name, exports] of [["helpers", helpers], ["controller", controller]]) {
  test(`${name} preserves slug parsing, attribution, visibility and legacy reactions`, async () => {
    for (const key of Object.keys(helpers)) assert.equal(controller[key], helpers[key]);
    assert.equal(exports.parseProjectSlug("project-15"), 15);
    assert.deepEqual(exports.parseDetailSlug(["project-15", "53"]), { projectId: 15, uniqueIndex: 53 });
    for (const slug of [undefined, [], ["project-15"], ["project-", "53"], ["project-15", "no"]]) {
      assert.equal(exports.parseDetailSlug(slug), null);
    }
    const comments = [{ id: 1, agentDisplayName: "Private agent", hasLiveAgentRow: false, storedAgentDisplayName: " Legacy " },
      { id: 2, agentDisplayName: "Current", hasLiveAgentRow: true, storedAgentDisplayName: "Old" }];
    assert.deepEqual(exports.applyDurableAgentAttribution(comments), [
      { id: 1, agentDisplayName: "Legacy" }, { id: 2, agentDisplayName: "Current" },
    ]);
    assert.equal(comments[0].storedAgentDisplayName, " Legacy ");
    const agent = { id: "agent-1", displayName: "Helper", photoURL: null, userId: 6, visibility: "PRIVATE", members: [] };
    for (const project of [exports.publicWaitingAgent, exports.projectVisibleTaskAgent]) {
      assert.equal(project(null, 6, 15), null);
      assert.equal(project(agent, 7, 15), null);
      assert.equal(project(agent, 6, 15).id, agent.id);
      assert.equal(project({ ...agent, visibility: "TEAM", members: [{ projectId: 15 }] }, 7, 15).id, agent.id);
    }
    const rows = [{ emoji: "thumbsup", count: "1" }], calls = [];
    const db = { $queryRaw: async (sql, ...values) => { calls.push({ sql: sql.join("?"), values }); return rows; } };
    assert.deepEqual(await exports.legacyDescriptionReactions(db, ""), []);
    assert.equal(calls.length, 0);
    assert.equal(await exports.legacyDescriptionReactions(db, "description-1"), rows);
    assert.deepEqual(calls[0].values, ["description-1"]);
    assert.match(calls[0].sql, /r\."isDeleted" = false/);
  });
}
