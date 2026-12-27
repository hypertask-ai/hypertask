const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-9364-agent-self-profile";
const OWNER_ID = 6;
const BASE = "https://hypertasks.s3.us-east-2.amazonaws.com";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString("base64");
const SELF_PICTURES = `${BASE}/tasks/attachments/agent-pictures/self-agent/`;
const KEY_PATTERN = /^tasks\/attachments\/agent-pictures\/self-agent\/[0-9a-f-]{36}\.png$/;
const picture = { content_type: "image/png", data: PNG };
const state = {};

const row = (id, displayName, photoURL = null) => [id, { id, userId: OWNER_ID, displayName, photoURL, revokedAt: null, archivedAt: null, runtimeType: "EXTERNAL", mcpTokenHash: "a".repeat(64), mcpTokenJti: "jti" }];
function seed({ actingAgentId = "self-agent", enabled = true, photoURL = null, write = "ok" } = {}) {
  Object.assign(state, { actingAgentId, enabled, write, writes: [], uploads: [], deletes: [], flagCalls: [] });
  state.rows = new Map([row("self-agent", "Old self", photoURL), row("other-agent", "Old other")]);
}
const ownedRow = (where) => [state.rows.get(where.id)].find((found) => found?.userId === where.userId);

const { handlePatchAgentRequest } = loadModule("src/lib/mcp/agents/lifecycleRequests.ts", {
  "@/lib/prisma": { default: { agent: {
    findFirst: async ({ where }) => ownedRow(where) && { ...ownedRow(where) },
    updateMany: async ({ where, data }) => {
      if (state.write === "throw") throw new Error("database down");
      if (state.write === "miss" || !ownedRow(where)) return { count: 0 };
      Object.assign(ownedRow(where), data);
      state.writes.push({ where: { ...where }, data: { ...data } });
      return { count: 1 };
    },
    updateManyAndReturn: async ({ where, data }) => {
      if (!ownedRow(where)) return [];
      Object.assign(ownedRow(where), data);
      state.writes.push({ where: { ...where }, data: { ...data } });
      return [{ ...ownedRow(where) }];
    },
  } } },
  "@/lib/flags": { isFeatureEnabled: async (key, userId) => state.flagCalls.push([key, userId]) && state.enabled },
  "@/lib/mcp/auth": {
    checkMcpRateLimit: async () => null,
    validateMcpAuth: async () => ({ user: { id: OWNER_ID, email: "owner@example.com" }, agentId: state.actingAgentId }),
    managementAgentTokenScope: () => undefined,
  },
  "@/lib/storage/hypertasksS3": { getHypertasksStoragePublicUrl: (key) => `${BASE}/${key}` },
  "@/lib/storage/uploadTaskAttachmentToS3": {
    TASK_ATTACHMENT_PREFIX: "tasks/attachments",
    uploadTaskAttachmentToS3: async (buffer, fileName, contentType, key) => state.uploads.push({ buffer, fileName, contentType, key }) && `${BASE}/${key}`,
    deleteTaskAttachmentObjectByKey: async (key) => state.deletes.push(key) > 0,
  },
  "@/lib/agents/visibility": { isVisibilityOnlyBody: () => false },
  "@/lib/agents/runtimeState": { clearAgentRuntimeSnapshot: async () => {} },
  "@/lib/mcp/agents/delegatedAccess": { checkAgentBoardDelegation: async () => null },
  "@/utils/controllers/agents/boardMembers": { getAccessibleAgentBoard: async () => null },
  "./updateBoards": { AgentBoardUpdateError: class extends Error {} },
});

async function patch(body, agentId = "self-agent") {
  const response = await handlePatchAgentRequest({ json: async () => body }, agentId);
  return { status: response.status, body: await response.json() };
}
function assertUntouched() {
  assert.deepEqual([state.writes, state.uploads, state.deletes], [[], [], []]);
  assert.deepEqual([...state.rows.values()].map((r) => [r.displayName, r.photoURL]), [["Old self", null], ["Old other", null]]);
}

test("the flag starts at Owner + QA", () => {
  const loaded = loadModule("src/lib/flags/definitions/htpr-9364-agent-self-profile.ts");
  assert.deepEqual([loaded.HTPR_9364_AGENT_SELF_PROFILE_FLAG, loaded.default.key, loaded.default.kind, loaded.default.defaultMode], [FLAG, FLAG, "feature", "OWNER_AND_QA"]);
});

test("an agent renames itself by id or by the self alias", async () => {
  for (const id of ["self-agent", "self"]) {
    seed();
    const response = await patch({ display_name: "  Board Helper  " }, id);
    assert.deepEqual([response.status, response.body.agent.id, response.body.agent.display_name], [200, "self-agent", "Board Helper"]);
    assert.deepEqual(state.flagCalls, [[FLAG, OWNER_ID]]);
    assert.deepEqual(state.writes, [{ where: { id: "self-agent", userId: OWNER_ID }, data: { displayName: "Board Helper" } }]);
  }
});

test("an agent sets its name and picture under a fresh agent-scoped key", async () => {
  seed();
  const response = await patch({ display_name: "Board Helper", picture });
  const [upload] = state.uploads;
  assert.match(upload.key, KEY_PATTERN);
  assert.deepEqual([upload.fileName, upload.contentType, upload.buffer], [upload.key, "image/png", Buffer.from(PNG, "base64")]);
  assert.deepEqual([response.status, response.body.agent.display_name, response.body.agent.photo_url], [200, "Board Helper", `${BASE}/${upload.key}`]);
  assert.deepEqual(state.writes.map((write) => write.data), [{ displayName: "Board Helper", photoURL: `${BASE}/${upload.key}` }]);
  await patch({ picture });
  assert.notEqual(state.uploads[1].key, upload.key);
});

test("a new picture deletes only the superseded managed picture", async () => {
  const kept = [`${BASE}/tasks/attachments/agent-pictures/other-agent/old.png`, `${SELF_PICTURES}../secret.png`, `${BASE}/tasks/attachments/123_report.png`, "https://example.com/avatar.png", null];
  for (const [photoURL, deletes] of [[`${SELF_PICTURES}old.png`, ["tasks/attachments/agent-pictures/self-agent/old.png"]], ...kept.map((url) => [url, []])]) {
    seed({ photoURL });
    assert.equal((await patch({ picture })).status, 200);
    assert.deepEqual(state.deletes, deletes, String(photoURL));
  }
});

test("a failed write deletes the new upload and keeps the old picture", async () => {
  for (const write of ["miss", "throw"]) {
    seed({ photoURL: `${SELF_PICTURES}old.png`, write });
    await patch({ picture }).then((response) => assert.equal(response.status, 404), (error) => assert.equal(error.message, "database down"));
    assert.deepEqual(state.deletes, [state.uploads[0].key]);
    assert.equal(state.rows.get("self-agent").photoURL, `${SELF_PICTURES}old.png`);
  }
});

test("an agent cannot rename or repicture another or an unknown agent", async () => {
  for (const [body, id] of [[{ display_name: "Stolen" }, "other-agent"], [{ picture }, "other-agent"], [{ display_name: "Stolen", picture }, "other-agent"], [{ display_name: "Ghost" }, "missing-agent"]]) {
    seed();
    const response = await patch(body, id);
    assert.deepEqual([response.status, response.body.error], [403, "Agents can only change their own name and picture"]);
    assertUntouched();
  }
});

test("bad pictures and names are refused before anything is stored", async () => {
  const pdf = Buffer.from("%PDF-1.4").toString("base64");
  const cases = [
    [{ picture: { content_type: "application/pdf", data: pdf } }, "picture.content_type"],
    [{ picture: { content_type: "image/svg+xml", data: Buffer.from("<svg/>").toString("base64") } }, "picture.content_type"],
    [{ picture: { content_type: "image/png", data: JPEG } }, "picture.content_type"],
    [{ picture: { data: PNG } }, "picture.content_type"],
    [{ picture: { content_type: "image/png", data: "%%% not base64 %%%" } }, "picture.data"],
    [{ picture: { content_type: "image/png", data: `data:image/png;base64,${PNG}` } }, "picture.data"],
    [{ picture: { content_type: "image/png", data: 42 } }, "picture.data"],
    [{ picture: { content_type: "image/png", data: "A".repeat(4 * 1024 * 1024 + 4) } }, "picture.data", "picture must be 3 MB or smaller"],
    [{ picture: "not an object" }, "picture"],
    [{ picture: null }, "picture"],
    ...["   ", "x".repeat(61), 42].map((display_name) => [{ display_name, picture }, "display_name"]),
  ];
  for (const [body, field, error] of cases) {
    seed();
    const response = await patch(body);
    assert.deepEqual([response.status, response.body.code, response.body.field], [400, "invalid_field", field], field);
    if (error) assert.equal(response.body.error, error);
    assertUntouched();
  }
});

test("mixed fields and flag off keep the old refusal", async () => {
  for (const [body, enabled] of [[{ display_name: "Board Helper", archived: true }, true], [{ display_name: "Board Helper" }, false], [{ picture }, false]]) {
    seed({ enabled });
    const response = await patch(body);
    assert.deepEqual([response.status, response.body.error], [403, "Agents cannot manage agents"]);
    assertUntouched();
  }
});

test("owner rename is unchanged and never reads the flag", async () => {
  seed({ actingAgentId: null, enabled: false });
  const response = await patch({ display_name: "  Release Helper  " }, "other-agent");
  assert.deepEqual([response.status, response.body.agent.display_name, response.body.agent.photo_url], [200, "Release Helper", undefined]);
  assert.deepEqual(state.flagCalls, []);
  assert.deepEqual(state.writes, [{ where: { id: "other-agent", userId: OWNER_ID }, data: { displayName: "Release Helper" } }]);
});

test("an agent cannot take or leave a manager name, but a manager keeps its picture rights", async () => {
  for (const [current, requested] of [
    ["Runner 2", "HT Product Lead"], ["Runner 2", "  Chief Of Staff  "], ["Runner 2", "INFRA MANAGER"],
    ["HT Design Lead", "Runner 2"], ["HT Design Lead", "HT Product Lead"],
  ]) {
    seed();
    state.rows.get("self-agent").displayName = current;
    const response = await patch({ display_name: requested, picture });
    assert.deepEqual([response.status, response.body.error], [403, "Agent tokens cannot claim or change manager names"], `${current} -> ${requested}`);
    assert.deepEqual([state.writes, state.uploads, state.deletes, state.rows.get("self-agent").displayName], [[], [], [], current]);
  }
  const response = await patch({ picture });
  assert.deepEqual([response.status, response.body.agent.display_name, state.uploads.length], [200, "HT Design Lead", 1]);
});

test("the owner still gives and removes manager names", async () => {
  seed({ actingAgentId: null });
  for (const requested of ["HT Product Lead", "Runner 2"]) {
    const response = await patch({ display_name: requested }, "other-agent");
    assert.deepEqual([response.status, response.body.agent.display_name], [200, requested]);
  }
});
