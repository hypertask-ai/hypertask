const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const { loadModule } = require("./helpers/loadModule.cjs");
const load = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, fsCache: false });
const properties = load(path.join(root, "src/app/api/ai/_lib/taskWriterProperties.ts"));
const failure = load(path.join(root, "src/utils/helperFunctions/describeTaskWriterFailure.ts"));
const { SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE } = load(path.join(root, "src/lib/aiAllowancePolicy.ts"));
const genericMessage = "Could not write this task, try again";

function allowanceError() {
  const error = new Error(SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE);
  error.name = "SharedAiAllowanceExceededError";
  return error;
}

async function post({ validate = true, output = "", error } = {}) {
  const stubs = {
    ai: { streamText: (args) => {
      if (error) args.onError?.({ error });
      return { textStream: (async function* () { if (output) yield output; })() };
    } },
    "next/server": { NextResponse: { json: Response.json } },
    "@/app/api/ai/_lib/editorAi": {
      errorMessage: (caught) => caught.message,
      sseFrame: (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      SSE_HEADERS: {}, filterOneImagePass: (text) => ({ emit: text, leftover: "" }),
    },
    "@/app/api/ai/_lib/modelProvider": { configureAiModelUsage() {} },
    "@/app/api/ai/_lib/sharedAllowance": {
      sharedAiAllowanceErrorMessage: (error) => error?.name === "SharedAiAllowanceExceededError" ? error.message : null,
    },
    "@/app/api/ai/_lib/taskWriterProperties": properties,
    "@/lib/auth/desktopCliTokenUser": { getDesktopCliTokenUser: async () => null, logDesktopCliAuthorization() {} },
    "@/app/api/ai/_lib/requestUser": { getAiRequestUser: async () => ({ id: 985 }) },
    "@/app/api/ai/_lib/taskWriterRun": {
      missingRequiredFields: () => false,
      taskWriterRequestSchema: { parse: (body) => body },
      prepareTaskWriterRun: async () => ({ selected: { model: {}, settings: {} }, instructions: "", messages: [], validateDraft: validate }),
    },
    "@/lib/errors/reportError": { reportError: async () => {} },
  };
  const route = loadModule("src/app/api/ai/task-writer/route.ts", stubs);
  const response = await route.POST({ json: async () => ({ projectId: 7077, PROMPT: "Write a task", aiMode: "AiTaskWriter" }) });
  return { content: await response.text() };
}

async function main() {
  const providerError = new Error("Provider is overloaded, try again in a minute");
  const cases = [[allowanceError(), SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE], [providerError, providerError.message]];
  for (const [error, expected] of cases) {
    for (const validate of [true, false]) {
      const result = await post({ error, validate });
      assert.match(result.content, /event: error/);
      assert.ok(result.content.includes(expected), result.content);
      assert.ok(result.content.includes("task-writer-stream-error"));
      assert.equal(result.content.includes(genericMessage), false);
      assert.equal(failure.describeTaskWriterStreamFailure(result.content), expected);
    }
  }
  const normal = '<h1 id="ai-generated-task-title">Task</h1><p>Do the thing.</p>';
  assert.equal((await post({ output: normal })).content, normal);
  assert.equal((await post({ output: normal, error: providerError })).content, normal);
  assert.ok((await post({})).content.includes(genericMessage));
  console.log("HTPR-7077 tests passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
