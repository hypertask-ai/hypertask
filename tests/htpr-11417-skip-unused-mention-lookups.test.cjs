const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const person = (id) => `<span data-type="mention" data-label="name-${id}">Person</span>`;
const agent = (id) => `<span data-type="mention" data-label="agent-${id}">Agent</span>`;

function setup(t, { released = Promise.resolve(), checkpointed = [] } = {}) {
  const env = { NEXT_PUBLIC_BASEURL: "https://app.example", NEXT_PUBLIC_HYPERAI_ID: "332" };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const calls = { queries: [], followers: [], emails: [], notifications: [], marks: [] };
  const read = (name, result) => async ({ where }) => {
    calls.queries.push([name, where.id]);
    await released;
    return result;
  };
  const { processMentionsFromCommentText } = loadModule("src/utils/controllers/comments/processMentions.ts", {
    "@/lib/prisma": {
      default: {
        task: { findUnique: read("task", { title: "Ticket", uniqueIndex: 42 }) },
        user: { findUnique: read("user", { displayName: "Author" }) },
        agent: { findUnique: read("agent", { displayName: "Robot" }) },
      },
    },
    "@/lib/httpClient": {
      postJsonWithResponse: async (url, body) => { calls.notifications.push([url, body]); },
    },
    "@/lib/configs/taskDetail.config": { default: {} },
    "@/lib/auth/session": { SESSION_COOKIE: "session", signSession: () => "signed" },
    "../notifications/sendMentionEmail": {
      sendMentionEmail: async (...args) => {
        calls.emails.push(args);
        return true;
      },
    },
    "@/utils/controllers/projects/getProjectMembers": {},
    "@/utils/controllers/followers/createFollowerService": {
      createFollowerService: async (input) => {
        calls.followers.push(input);
        return { status: 201 };
      },
    },
  });
  const deliveryProgress = {
    has: (stage, recipient) => checkpointed.includes(`${stage}:${recipient}`),
    beforeDelivery: async () => {},
    mark: async (stage, recipient) => { calls.marks.push(`${stage}:${recipient}`); },
  };
  const run = (text, extra = {}) => processMentionsFromCommentText({
    text, commentId: 44, taskId: 91, projectId: 15, mentionedBy: 6, failOnError: true, deliveryProgress, ...extra,
  });
  return { calls, run };
}

for (const [name, text] of [
  ["no mentions", "<p>Hello</p>"],
  ["only skipped, self and HyperAI mentions", person(6) + person(332) + person(8)],
]) {
  test(`a comment with ${name} reads and delivers nothing`, async (t) => {
    const { calls, run } = setup(t);
    await run(text, { skipUserIds: [8] });
    assert.deepEqual(calls, { queries: [], followers: [], emails: [], notifications: [], marks: [] });
  });
}

for (const actor of [{}, { fromAgentId: "agent-1" }]) {
  test(`an agent-only mention from ${actor.fromAgentId ?? "a person"} follows without lookups`, async (t) => {
    const { calls, run } = setup(t);
    await run(agent("agent-2"), actor);
    assert.deepEqual(calls, {
      queries: [],
      followers: [{ taskId: 91, mentionById: 6, agentId: "agent-2", commentId: 44, ...actor }],
      emails: [],
      notifications: [],
      marks: ["follower:agent:agent-2"],
    });
  });
}

test("a resumed mention with its email delivered finishes the other stages without lookups", async (t) => {
  const { calls, run } = setup(t, { checkpointed: ["email:user:7"] });
  await run(person(7));
  assert.deepEqual(calls.queries, []);
  assert.deepEqual(calls.emails, []);
  assert.equal(calls.notifications.length, 1);
  assert.deepEqual(calls.marks, ["follower:user:7", "notification:user:7"]);
});

test("one undelivered email among resumed mentions still loads its details", async (t) => {
  const { calls, run } = setup(t, { checkpointed: ["email:user:7"] });
  await run(person(7) + person(8));
  assert.deepEqual(calls.queries, [["task", 91], ["user", 6]]);
  assert.deepEqual(calls.emails.map(([receiver, sender, title]) => [receiver, sender, title]), [[8, "Author", "Ticket"]]);
});

for (const [actor, extra, actorId, sender] of [
  ["user", {}, 6, "Author"],
  ["agent", { fromAgentId: "agent-1" }, "agent-1", "Robot"],
]) {
  test(`a person mentioned by a ${actor} gets the full email after parallel lookups`, async (t) => {
    const { promise: released, resolve: release } = Promise.withResolvers();
    const { calls, run } = setup(t, { released });
    const text = person(7);
    const pending = run(text, extra);
    await new Promise(setImmediate);
    const startedBeforeRelease = [...calls.queries];
    release();
    await pending;
    assert.deepEqual(startedBeforeRelease, [["task", 91], [actor, actorId]]);
    assert.deepEqual(calls.emails, [
      [7, sender, "Ticket", "https://app.example/detail/project-15/42", "mention", text, 91],
    ]);
    assert.deepEqual(calls.followers, [{ userId: 7, taskId: 91, mentionById: 6 }]);
    assert.deepEqual(calls.notifications, [
      ["https://app.example/api/comments/createMention", { userId: 7, taskId: 91, commentId: 44, projectId: 15, ...extra }],
    ]);
    assert.deepEqual(calls.marks, ["follower:user:7", "email:user:7", "notification:user:7"]);
  });
}
