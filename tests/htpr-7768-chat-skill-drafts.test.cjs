const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { Prisma } = require("@prisma/client");

function harness({ enabled = true } = {}) {
  const skills = [];
  const tokens = new Map();
  const redis = {
    set: async (key, value) => { tokens.set(key, value); },
    getdel: async (key) => { const value = tokens.get(key); tokens.delete(key); return value ?? null; },
  };
  const prisma = { aI_Skill: {
    findFirst: async ({ where }) => skills.find(skill => Object.entries(where).every(([key, value]) => skill[key] === value)) ?? null,
    create: async ({ data }) => { const skill = { id: skills.length + 1, updatedAt: new Date(0), ...data }; skills.push(skill); return skill; },
    update: async ({ where, data }) => {
      const skill = skills.find(skill => skill.id === where.id);
      if (where.updatedAt && skill.updatedAt.getTime() !== where.updatedAt.getTime()) {
        throw new Prisma.PrismaClientKnownRequestError("Record changed", { code: "P2025", clientVersion: "test" });
      }
      Object.assign(skill, data, { updatedAt: new Date(skill.updatedAt.getTime() + 1) });
      return structuredClone(skill);
    },
  } };
  const mocks = {
    "ai": { tool: value => value },
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/ai/tools/execution": { withToolErrors: fn => fn },
    "@/lib/ai/tools/helpers": { sanitizeForJson: value => JSON.parse(JSON.stringify(value)) },
    "@/app/api/ai/_lib/skillAccess": {
      assertSkillScopeAccess: async (id, scope, projectId) => {
        if (scope === "project" && projectId !== 15) throw new Error("access denied");
        return scope === "user" ? { userId: id, projectId: null } : { userId: null, projectId };
      },
      getAccessibleSkill: async (userId, id) => {
        const skill = skills.find(skill => skill.id === id && (skill.userId === userId || skill.projectId === 15));
        if (!skill) throw new Error("access denied");
        return structuredClone(skill);
      },
    },
  };
  const create = load("src/lib/ai/tools/createSkill.ts", mocks).createCreateSkillTool;
  const update = load("src/lib/ai/tools/updateSkill.ts", mocks).createUpdateSkillTool;
  function turn({ userId = 985, sessionId = "skill-session" } = {}) {
    const context = { skillDraftsEnabled: enabled, user: { id: userId }, confirmationSessionId: sessionId, bulkPreviewsIssued: new Set(), sendStatus() {} };
    const creator = create(context).hypertask_create_skill;
    const updater = update(context).hypertask_update_skill;
    return {
      create: input => creator.execute(creator.inputSchema.parse(input)),
      update: input => updater.execute(updater.inputSchema.parse(input)),
    };
  }
  return { skills, turn, redis };
}

const draft = { name: "Acceptance review", slug: "acceptance-review", description: "Check missing acceptance criteria", argument_hint: "[ticket]", body: "Read the ticket.\nList missing acceptance criteria.\nAsk one focused question." };

for (const scope of ["user", "project"]) {
  test(`${scope}: preview saves nothing, same-turn approval is refused, later approval saves the exact draft`, async () => {
    const h = harness();
    const input = { ...draft, scope, ...(scope === "project" ? { project_id: 15 } : {}) };
    const first = h.turn();
    const preview = await first.create(input);
    assert.equal(preview.confirmation_required, true);
    assert.equal(preview.skill.slug, draft.slug);
    assert.equal(preview.skill.body, draft.body);
    assert.equal(preview.scope, scope);
    assert.equal(preview.skill.argumentHint, draft.argument_hint);
    assert.equal(h.skills.length, 0);
    assert.equal((await first.create({ ...input, confirmed: true })).confirmation_required, true);
    assert.equal(h.skills.length, 0);
    const saved = await h.turn().create({ ...input, confirmed: true });
    assert.equal(saved.success, true);
    assert.equal(h.skills.length, 1);
    assert.equal(saved.skill.body, draft.body);
    assert.equal(saved.skill.userId, scope === "user" ? 985 : null);
    assert.equal(saved.skill.projectId, scope === "project" ? 15 : null);
    assert.equal(saved.skill.enabled, true);
  });
}

test("claimed approval without a preview cannot create a skill", async () => {
  const h = harness();
  assert.equal((await h.turn().create({ ...draft, confirmed: true })).confirmation_required, true);
  assert.equal(h.skills.length, 0);
});

for (const change of [{ body: "Different instructions" }, { scope: "project", project_id: 15 }, { enabled: false }, { slug: "different-slug" }]) {
  test(`changed draft needs fresh approval: ${JSON.stringify(change)}`, async () => {
    const h = harness();
    await h.turn().create(draft);
    assert.equal((await h.turn().create({ ...draft, ...change, confirmed: true })).confirmation_required, true);
    assert.equal(h.skills.length, 0);
  });
}

for (const identity of [{ sessionId: "another-session" }, { userId: 2343 }]) {
  test(`approval is isolated: ${JSON.stringify(identity)}`, async () => {
    const h = harness();
    await h.turn().create(draft);
    assert.equal((await h.turn(identity).create({ ...draft, confirmed: true })).confirmation_required, true);
    assert.equal(h.skills.length, 0);
  });
}

test("rejected drafts save nothing and unavailable confirmation storage fails closed", async () => {
  const h = harness();
  await h.turn().create(draft);
  assert.equal(h.skills.length, 0);
  h.redis.getdel = async () => { throw new Error("Redis unavailable"); };
  assert.equal((await h.turn().create({ ...draft, confirmed: true })).confirmation_required, true);
  assert.equal(h.skills.length, 0);
});

test("an existing slug offers an update, which also requires a fresh approved draft", async () => {
  const h = harness();
  await h.turn().create(draft);
  const saved = await h.turn().create({ ...draft, confirmed: true });
  const collision = await h.turn().create({ ...draft, body: "Replacement instructions" });
  assert.equal(collision.success, false);
  assert.equal(collision.existing_skill.id, saved.skill.id);
  assert.match(collision.message, /update/i);
  assert.equal(h.skills.length, 1);
  const update = { skill_id: saved.skill.id, body: "Replacement instructions" };
  const preview = await h.turn().update(update);
  assert.equal(preview.confirmation_required, true);
  assert.equal(preview.skill.name, draft.name);
  assert.equal(preview.skill.body, update.body);
  assert.equal(h.skills[0].body, draft.body);
  assert.equal((await h.turn().update({ ...update, body: "Edited again", confirmed: true })).confirmation_required, true);
  assert.equal(h.skills[0].body, draft.body);
  assert.equal((await h.turn().update({ ...update, confirmed: true })).success, true);
  assert.equal(h.skills[0].body, update.body);
});

test("SKILL.md previews use the existing parser and normalized slug rules", async () => {
  const h = harness();
  const markdown = "---\nname: Session Review\ndescription: Review this workflow\nargument-hint: '[ticket]'\n---\nRead the ticket.\nThen list gaps.";
  const preview = await h.turn().create({ markdown });
  assert.equal(preview.confirmation_required, true);
  assert.equal(preview.skill.slug, "session-review");
  assert.equal(preview.skill.body, "Read the ticket.\nThen list gaps.");
  const saved = await h.turn().create({ markdown, confirmed: true });
  assert.equal(saved.success, true);
  assert.equal(saved.skill.slug, "session-review");
});

test("inaccessible scopes and skills are refused before preview or write", async () => {
  const h = harness();
  await assert.rejects(h.turn().create({ ...draft, scope: "project", project_id: 99 }), /access denied/);
  await assert.rejects(h.turn().update({ skill_id: 999, body: "No access", confirmed: true }), /access denied/);
  assert.equal(h.skills.length, 0);
});


test("new skills appear immediately after a chat turn, even when an older menu request finishes late", async (t) => {
  const { fetchSlashSkills, invalidateSlashSkills } = load("src/lib/skills/slashSkills.ts", {
    "lucide-react": { Sparkles: () => null },
  });
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  let resolveOld;
  global.fetch = () => new Promise(resolve => { resolveOld = resolve; });
  const oldRequest = fetchSlashSkills(15);
  invalidateSlashSkills();
  const newSkill = { ...draft, description: draft.description, enabled: true, projectId: 15 };
  global.fetch = async () => ({ ok: true, json: async () => ({ skills: [newSkill] }) });
  assert.deepEqual((await fetchSlashSkills(15)).map(skill => skill.slug), [draft.slug]);
  resolveOld({ ok: true, json: async () => ({ skills: [] }) });
  await oldRequest;
  assert.deepEqual((await fetchSlashSkills(15)).map(skill => skill.slug), [draft.slug]);
});


for (const duringCommit of [false, true]) {
  test(`a concurrent edit cannot approve an unseen skill body (${duringCommit ? "atomic save" : "before approval"})`, async () => {
    const h = harness();
    await h.turn().create(draft);
    const { skill } = await h.turn().create({ ...draft, confirmed: true });
    const update = { skill_id: skill.id, name: "Revised name" };
    await h.turn().update(update);
    const concurrentEdit = () => {
      h.skills[0].body = "Changed by another editor";
      h.skills[0].updatedAt = new Date(1000);
    };
    if (duringCommit) {
      const getdel = h.redis.getdel;
      h.redis.getdel = async key => { concurrentEdit(); return getdel(key); };
    } else concurrentEdit();
    const outcome = await h.turn().update({ ...update, confirmed: true });
    assert.equal(outcome.success, false);
    if (!duringCommit) assert.equal(outcome.confirmation_required, true);
    else assert.match(outcome.error, /changed|draft/i);
    assert.equal(h.skills[0].name, draft.name);
    assert.equal(h.skills[0].body, "Changed by another editor");
  });
}


test("flag Off preserves direct creation and updates without draft confirmation", async () => {
  const h = harness({ enabled: false });
  const saved = await h.turn().create(draft);
  assert.equal(saved.success, true);
  assert.equal(h.skills[0].body, draft.body);
  const updated = await h.turn().update({ skill_id: saved.skill.id, body: "Direct update" });
  assert.equal(updated.success, true);
  assert.equal(h.skills[0].body, "Direct update");
});

test("the same reviewed draft can be confirmed using structured fields instead of SKILL.md", async () => {
  const h = harness();
  const markdown = `---\nname: ${draft.name}\ndescription: ${draft.description}\nargument-hint: '${draft.argument_hint}'\n---\n${draft.body}`;
  const preview = await h.turn().create({ markdown });
  assert.equal(preview.confirmation_required, true);
  const saved = await h.turn().create({ ...draft, confirmed: true });
  assert.equal(saved.success, true);
  assert.equal(h.skills.length, 1);
  assert.equal(h.skills[0].body, draft.body);
});

test("equivalent markdown and structured updates share the reviewed complete draft", async () => {
  const h = harness();
  await h.turn().create(draft);
  const { skill } = await h.turn().create({ ...draft, confirmed: true });
  const fields = { skill_id: skill.id, name: "Updated review", slug: "updated-review", description: "Updated description", argument_hint: "[change]", body: "Updated instructions" };
  const markdown = "---\nname: Updated review\ndescription: Updated description\nargument-hint: '[change]'\n---\nUpdated instructions";
  assert.equal((await h.turn().update({ skill_id: skill.id, markdown })).confirmation_required, true);
  const saved = await h.turn().update({ ...fields, confirmed: true });
  assert.equal(saved.success, true);
  assert.equal(h.skills[0].name, "Updated review");
  assert.equal(h.skills[0].body, "Updated instructions");
});

test("chat completion refreshes the existing skill picker cache", async (t) => {
  const skills = load("src/lib/skills/slashSkills.ts", { "lucide-react": { Sparkles: () => null } });
  const originalFetch = global.fetch;
  const originalLog = console.log;
  t.after(() => { global.fetch = originalFetch; console.log = originalLog; });
  console.log = () => {};
  let rows = [];
  global.fetch = async () => ({ ok: true, json: async () => ({ skills: rows }) });
  assert.deepEqual(await skills.fetchSlashSkills(15), []);
  rows = [{ slug: "new-skill", name: "New skill", enabled: true, projectId: 15 }];
  const { consumeAiChatStream } = load("src/hooks/MultiPages/AIChat/aiChatStream.ts", {
    "@/lib/skills/slashSkills": skills,
    "@/lib/realtime/taskCommentsRefresh": { refreshTaskComments: async () => {} },
    "@/lib/realtime/shared": {},
    "@/hooks/Inbox/useGetNotifications": { INBOX_QUERY_KEY: ["inbox"] },
    "./aiChatShared": { parseAiStreamErrorContent: value => value },
  });
  const replies = [];
  await consumeAiChatStream({
    skillDraftsEnabled: true,
    response: new Response('event: content\ndata: {"content":"Saved"}\n\nevent: done\ndata: {"status":"complete","assistant_persisted":true}\n\n'),
    session: { id: "session" }, assistantMessageId: "reply",
    setAgentStatus() {}, setIsTyping() {}, updateSessionTitle() {},
    queryClient: { refetchQueries: async () => {} },
    addMessageToSessionQuery: (_, reply) => replies.push(reply),
  });
  assert.equal(replies.at(-1).content, "Saved");
  assert.deepEqual((await skills.fetchSlashSkills(15)).map(skill => skill.slug), ["new-skill"]);
});

test("the server sends the skill draft prompt and enables its tools", async () => {
  const calls = [], prompts = [];
  const { runModelTurn } = load("src/lib/ai/chatStream/modelTurn.ts", {
    "@/lib/prisma": {},
    "@/lib/flags": stubFlags({ "htpr-7514-inline-agent-images": false, "htpr-7622-ai-settings": false, "htpr-7683-ai-chat-ticket-rows": false, "htpr-7756-chat-opens-task": false, "htpr-7769-ai-team-settings": false }),
    "@/lib/ai/chatStream/ticketGroups": { hydrateTicketGroups: async () => undefined },
    "@/app/api/ai/_lib/currentTaskContext": { loadCurrentTaskContext: async () => "" },
    "@/app/api/ai/chat/stream/streamLease": {},
    "@/app/api/ai/_lib/heartbeatExecution": {},
    "@/app/api/ai/chat/stream/persistAssistantMessage": {},
    "@/utils/controllers/comments/linkifyTicketRefs": {},
    "@/lib/ai/chatStream/prompt": { LEAN_AGENT_SYSTEM_PROMPT: "chat prompt", CHAT_REQUEST_WRITING_STYLE: "writing style", PRODUCT_ANSWERS_FROM_DOCS_PROMPT: "", chatSurfacePrompt: () => "" },
    "@/app/api/ai/_lib/modelProvider": { configureAiModelUsage() {}, aiPromptCachingEnabled: async () => false },
    "@/lib/ai/chatStream/content": { createImageAwareUserContent: () => "request" },
    "@/lib/ai/tools/metadata": {}, "@/lib/ai/chatStream/title": {},
    "@/lib/ai/tools/compactSchemas": { compactChatToolSchemas: (tools) => tools },
    "@/lib/ai/tools": { buildTools: (...args) => { calls.push(args); return {}; } },
    "@/lib/ai/tools/showTicketRows": { TICKET_ROWS_PROMPT: "" },
    "@/lib/ai/settings/catalog": { settingsPages: {}, settingProposalCard: () => ({}) },
    "@/app/api/ai/_lib/chatSkillResolution": {},
    "./modelReply": { generateModelReply: async (_, inputs) => { prompts.push(inputs.instructions); return null; } },
    "./chatNames": { nameChatFromFirstMessage: async () => null },
  });
  const providerAbort = new AbortController();
  await runModelTurn({ body: { user_context: { id: 999 } }, dbUser: { id: 985 }, selected: { model: "test-model" }, providerAbort, send() {} }, {}, {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0][10], true, "skill drafts tools stay on");
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].includes("SAVE A WORKFLOW AS A SKILL"), true);
});
