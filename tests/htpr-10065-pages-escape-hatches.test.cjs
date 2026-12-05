const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("due-date queue forwards the job and returns its result", async () => {
  const calls = [];
  const { default: handler } = loadModule("src/pages/api/queues/duedateQueue.ts", {
    "@/lib/qstash": { withQstashSignature: (handler) => handler },
    "@/utils/controllers/tasks/invokeDueDate": {
      default: async (job) => { calls.push(job); return "invoked"; },
    },
  });
  const body = { taskId: 42, projectId: 15 };
  const res = {
    status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await handler({ body }, res);
  assert.deepEqual(calls, [body]);
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { ok: true, result: "invoked" });
});

test("due-date queue reports invocation failures", async () => {
  const { default: handler } = loadModule("src/pages/api/queues/duedateQueue.ts", {
    "@/lib/qstash": { withQstashSignature: (handler) => handler },
    "@/utils/controllers/tasks/invokeDueDate": {
      default: async () => { throw new Error("queue failure"); },
    },
  });
  const res = {
    status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await handler({ body: { taskId: 42, projectId: 15 } }, res);
  assert.equal(res.code, 500);
  assert.deepEqual(res.body, { ok: false });
});
