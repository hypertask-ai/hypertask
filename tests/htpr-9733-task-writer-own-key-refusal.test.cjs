const assert = require("node:assert/strict");
const test = require("node:test");
const { APICallError } = require("ai");
const { loadModule } = require("./helpers/loadModule.cjs");

function providerFailure(statusCode, errorClass) {
  return new APICallError({
    message: errorClass,
    url: "https://ai-provider.invalid",
    requestBodyValues: {},
    statusCode,
    isRetryable: false,
  });
}

async function post({ usageProvider = "byok:deepseek", error, splitTasks = true, streamThrows = false }) {
  const reports = [];
  const route = loadModule("src/app/api/ai/task-writer/route.ts", {
    ai: {
      Output: { object: () => ({}) },
      generateText: async () => { throw error; },
      streamText: (args) => {
        args.onError?.({ error });
        return { textStream: (async function* () { if (streamThrows) throw error; })() };
      },
    },
    "next/server": { NextResponse: { json: Response.json } },
    "@/lib/net/downloadWithoutBrotli": { downloadWithoutBrotli: async () => null },
    "@/lib/ai/taskWriterDueDate": {},
    "@/lib/ai/taskWriterTicketType": { TICKET_TYPE_HEADER: "X-Task-Writer-Ticket-Type" },
    "@/lib/errors/reportError": { reportError: async (payload) => { reports.push(payload); } },
    "@/app/api/ai/_lib/modelProvider": { configureAiModelUsage() {} },
    "@/app/api/ai/_lib/editorAi": {
      createSseErrorResponse: (message, status) => new Response(message, { status }),
      errorMessage: (caught) => caught.message,
      filterOneImagePass: (text) => ({ emit: text, leftover: "" }),
      sseFrame: (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      SSE_HEADERS: {},
    },
    "@/lib/auth/desktopCliTokenUser": { getDesktopCliTokenUser: async () => null, logDesktopCliAuthorization() {} },
    "@/app/api/ai/_lib/requestUser": { getAiRequestUser: async () => ({ id: 985 }) },
    "@/app/api/ai/_lib/taskWriterProperties": {},
    "@/app/api/ai/_lib/taskWriterRun": {
      AiFeatureDisabledError: class extends Error {},
      AutoDescriptionSuggestionsDisabledError: class extends Error {},
      ProjectAccessError: class extends Error {},
      missingRequiredFields: () => false,
      taskWriterRequestSchema: { parse: (body) => body },
      prepareTaskWriterRun: async () => ({
        selected: { model: {}, settings: {}, usageProvider },
        instructions: "",
        messages: [],
        splitTasks,
        tasksSchema: { parse: (value) => value },
      }),
    },
  });
  const response = await route.POST({ json: async () => ({ projectId: 15, PROMPT: "Write a task", aiMode: "AiTaskWriter" }) });
  return { status: response.status, text: await response.text(), reports };
}

test("a team's own DeepSeek key out of credit tells the user to top it up and pages no one", async () => {
  const result = await post({ error: providerFailure(402, "credit_exhausted") });
  assert.equal(result.status, 402);
  assert.deepEqual(JSON.parse(result.text), {
    error: "Your DeepSeek key has run out of credit. Top it up, or change it in Settings, AI, Bring your own key.",
  });
  assert.equal(result.reports.length, 0);
});

test("a rejected own key asks the user to update it and pages no one", async () => {
  const result = await post({ error: providerFailure(401, "auth_or_refusal") });
  assert.equal(result.status, 403);
  assert.match(JSON.parse(result.text).error, /^Your DeepSeek key was rejected\./);
  assert.equal(result.reports.length, 0);
});

for (const streamThrows of [false, true]) {
  const stage = streamThrows ? "stream" : "stream-empty";
  test(`the streaming writer shows the own-key message at ${stage} without an incident`, async () => {
    const result = await post({ error: providerFailure(402, "credit_exhausted"), splitTasks: false, streamThrows });
    assert.equal(result.status, 200);
    assert.match(result.text, /"code":"task-writer-stream-error"/);
    assert.match(result.text, /Your DeepSeek key has run out of credit\./);
    assert.equal(result.reports.length, 0);
  });

  for (const options of [
    { usageProvider: "gateway", error: providerFailure(402, "credit_exhausted") },
    { error: providerFailure(500, "upstream_server_error") },
  ]) {
    test(`streaming ${stage} still reports once for ${options.usageProvider ?? "upstream failure"}`, async () => {
      const result = await post({ ...options, splitTasks: false, streamThrows });
      assert.equal(result.status, 200);
      assert.match(result.text, /event: error/);
      assert.equal(result.reports.length, 1);
      assert.equal(result.reports[0].source, "handled");
      assert.equal(result.reports[0].extra.stage, stage);
    });
  }
}

test("platform-funded credit running out still reports an incident", async () => {
  const result = await post({ usageProvider: "gateway", error: providerFailure(402, "credit_exhausted") });
  assert.equal(result.status, 500);
  assert.equal(result.reports.length, 1);
  assert.equal(result.reports[0].extra.stage, "request");
});

test("other own-key failures still report an incident", async () => {
  const result = await post({ error: providerFailure(500, "upstream_server_error") });
  assert.equal(result.status, 500);
  assert.equal(result.reports.length, 1);
});
