const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const user = { id: 7, email: "reader@example.test", displayName: "Reader" };
const sessionId = "11111111-1111-4111-8111-111111111111";

function harness(session = { session_id: sessionId }) {
  const started = [];
  const gates = {};
  const seen = { reports: [], logs: [], streams: [] };
  const wait = (name) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    gates[name] = { resolve, reject };
    return (args) => {
      started.push(name);
      seen[name] = args;
      return promise;
    };
  };
  const projectStamp = wait("projectStamp");
  const taskStamp = wait("taskStamp");
  const { POST } = loadModule("src/app/api/ai/chat/stream/route.ts", {
    "next/server": {},
    "@/lib/ai/chatStream/ticketGroups": {},
    "@/lib/agents/chatAccess": { loadSidebarChatRequest: async () => ({ ok: true }) },
    "@/lib/ai/chatStream/turnModel": {
      loadTurnModel: async () => {
        started.push("turnModel");
        return {};
      },
    },
    "@/lib/ai/chatStream/stream": {
      createChatStream: (options) => {
        seen.streams.push(options);
        return new Response("started");
      },
    },
    "@/app/api/ai/_lib/requestUser": { getAiRequestUser: async () => user, getCliBearerChatUser: async () => null },
    "@/app/api/ai/_lib/cronServiceAuth": { getCronServiceRequestUser: async () => null },
    "@/lib/nativeAgent/heartbeatTurnEnvelope": {},
    "@/lib/prisma": {
      default: {
        user: { findUnique: wait("user") },
        chatSession: {
          updateMany: (args) => (Object.hasOwn(args.data, "projectId") ? projectStamp(args) : taskStamp(args)),
        },
      },
    },
    "@/app/api/ai/chat/stream/ensureNativeChatTurn": {},
    "@/app/api/ai/_lib/currentTaskContext": { resolveAiUsageTaskId: wait("contextTask") },
    "@/app/api/ai/chat/stream/streamLease": { acquireAiChatStreamLease: async () => ({}) },
    "@/app/api/ai/_lib/heartbeatExecution": {},
    "@/lib/ai/chatStream/errors": {
      createSseErrorResponse: (message, status = 200) => new Response(message, { status }),
      requestErrorMessage: String,
      reportHandledChatError: async (error, stage) => seen.reports.push([error, stage]),
      errorMessage: (error) => error.message,
    },
    "@/lib/ai/chatStream/request": { chatRequestSchema: { parse: (body) => body } },
    "@/lib/ai/tools/constants": { SSE_HEADERS: {} },
  }, { globals: { console: { ...console, error: (...args) => seen.logs.push(args) } } });
  const pending = POST({
    headers: new Headers(),
    json: async () => ({ message: "Summarize this", default_context: { project_id: 15, task_id: 42 }, ...session }),
  });
  return { started, gates, seen, pending };
}

async function reachStamps() {
  const h = harness();
  await tick();
  h.gates.contextTask.resolve(42);
  h.gates.user.resolve(user);
  await tick();
  return h;
}

test("the user and ticket context lookups start together", async () => {
  const { started, gates, seen, pending } = harness({});
  await tick();
  assert.deepEqual([...started].sort(), ["contextTask", "user"]);
  assert.deepEqual(seen.user.where, { id: 7 });
  assert.deepEqual(seen.contextTask, { taskId: 42, projectId: 15, userId: 7 });

  gates.user.resolve(user);
  await tick();
  assert.equal(started.includes("turnModel"), false);
  gates.contextTask.resolve(42);

  assert.equal(await (await pending).text(), "started");
  assert.deepEqual(started.slice(2), ["turnModel"]);
  assert.equal(seen.streams[0].contextTaskId, 42);
  assert.deepEqual(seen.streams[0].dbUser, user);
});

test("a user lookup failure is reported ahead of an earlier ticket context failure", async () => {
  const { gates, seen, pending } = harness();
  await tick();
  const failure = new Error("user failed");
  gates.contextTask.reject(new Error("context failed"));
  await tick();
  gates.user.reject(failure);

  assert.equal(await (await pending).text(), "user failed");
  assert.deepEqual(seen.reports, [[failure, "load-user"]]);
  assert.equal(seen.streams.length, 0);
});

test("a missing user is unauthorized even when the ticket context lookup fails", async () => {
  const { gates, seen, pending } = harness();
  await tick();
  gates.contextTask.reject(new Error("context failed"));
  await tick();
  gates.user.resolve(null);

  assert.equal((await pending).status, 401);
  assert.deepEqual(seen.reports, []);
  assert.equal(seen.streams.length, 0);
});

test("a ticket context failure still rejects the request for a known user", async () => {
  const { gates, seen, pending } = harness();
  const rejected = assert.rejects(pending, { message: "context failed" });
  await tick();
  gates.contextTask.reject(new Error("context failed"));
  gates.user.resolve(user);
  await rejected;
  assert.equal(seen.streams.length, 0);
});

test("both session stamps start together and finish before the model loads", async () => {
  const { started, gates, seen, pending } = await reachStamps();
  assert.deepEqual(started.slice(2).sort(), ["projectStamp", "taskStamp"]);
  assert.deepEqual(seen.projectStamp, { where: { id: sessionId, userId: 7, projectId: null }, data: { projectId: 15 } });
  assert.deepEqual(seen.taskStamp, { where: { id: sessionId, userId: 7, taskId: null }, data: { taskId: 42 } });

  gates.taskStamp.resolve({ count: 1 });
  await tick();
  assert.equal(started.includes("turnModel"), false);
  gates.projectStamp.resolve({ count: 1 });

  assert.equal(await (await pending).text(), "started");
  assert.equal(started.at(-1), "turnModel");
  assert.deepEqual(seen.logs, []);
});

for (const failures of [["projectStamp"], ["taskStamp"], ["projectStamp", "taskStamp"]]) {
  test(`${failures.join(" and ")} failure is logged and the reply still starts`, async () => {
    const { gates, seen, pending } = await reachStamps();
    const errors = { projectStamp: new Error("project failed"), taskStamp: new Error("task failed") };
    for (const name of ["projectStamp", "taskStamp"]) {
      if (failures.includes(name)) gates[name].reject(errors[name]);
      else gates[name].resolve({ count: 1 });
    }

    assert.equal(await (await pending).text(), "started");
    assert.deepEqual(seen.logs, failures.map((name) => [
      `[ai/chat/stream] session ${name === "projectStamp" ? "projectId" : "taskId"} stamp failed:`,
      errors[name],
    ]));
  });
}
