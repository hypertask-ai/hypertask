const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const writerHtml = `<h2>What's wrong or wanted</h2>
<p>The pricing page PDF link returns a dead file, so people who want the plan breakdown get nothing.</p>
<h2>Done when</h2>
<p>The pricing page PDF link downloads the current plan breakdown.</p>`;

function aiStubs(generateTaskWriterDraft) {
  return {
    "@/app/api/ai/_lib/taskWriterDraft": { generateTaskWriterDraft },
    "@/app/api/ai/_lib/taskWriterRun": { taskWriterRequestSchema: { parse: (request) => request } },
  };
}

function validators(mocks = {}) {
  return load("src/lib/mcp/tasks/validators.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    ...mocks,
  });
}

function composeHelper(mocks = {}) {
  return load("src/lib/mcp/tasks/composeCreate.ts", mocks);
}

function taskCreate(mocks = {}) {
  const ctx = { user: { id: 6 }, agentId: "agent", teamScope: null };
  const calls = { writes: [] };
  const post = load("src/lib/mcp/operations/tasks/create/operation.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init), NextRequest: Request } },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (fn) => fn,
      validateMcpRouteAuth: async () => ctx,
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async (projectId) => ({ project: { id: projectId, uniqueIdentifier: "QA", teamId: null } }),
      getSectionForTask: async () => ({ section: { id: 1, section_title: "Todo" } }),
      validateParentTask: async () => ({}),
      validateProjectMemberIds: async () => ({ invalidIds: [] }),
      matchLabelIds: (projectLabels, labels) => ({
        ids: labels.map((label) => `label-${label}`),
        unresolved: labels.filter((label) => !projectLabels.some((row) => row.value === label)),
      }),
      createTask: async (data) => {
        calls.writes.push(data);
        return { id: 42, ...data };
      },
    },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (task) => task },
    "@/lib/mcp/idempotency/idempotencyStore": {
      normalizeIdempotencyKey: () => null,
      withIdempotency: async (_operation, _user, _key, _body, write) => write(),
      IdempotencyAccessError: class extends Error {},
      IdempotencyInProgressError: class extends Error {},
    },
    "@/lib/prisma": {
      default: {
        label: {
          findMany: async () => [
            { id: "label-bug", value: "bug" },
            { id: "label-pricing", value: "pricing" },
          ],
        },
      },
    },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (text) => text },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => null },
    "@/lib/mcp/operationContext": { getMcpOperationContext: () => null },
    "@/lib/mcp/fieldError": { buildFieldError: (code, field, message) => ({ code, field, message }) },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    ...mocks,
  }).POST;
  return {
    calls,
    post: (fields, projectId) =>
      post(new Request("https://app.hypertask.ai/api/mcp/tasks/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: projectId, ...fields }),
      })),
  };
}

test("compose with only a rough prompt validates without a title", () => {
  const { validateCreateTaskBody } = validators();
  const result = validateCreateTaskBody(
    { project_id: 15, compose: true, prompt: "broken pdf link on inne site" },
    null
  );
  assert.equal(result.valid, true, JSON.stringify(result.valid ? {} : result.response));
  assert.equal(result.data.title, "Broken pdf link on inne site");
  assert.equal(result.data.compose, true);
  assert.equal(result.data.prompt, "broken pdf link on inne site");
  assert.equal(result.data.description, "<p>broken pdf link on inne site</p>");
});

test("compose title derivation falls back to a trimmed first line", () => {
  const { validateCreateTaskBody } = validators();
  const result = validateCreateTaskBody(
    { project_id: 15, compose: true, prompt: "   " , description: "!?!" },
    null
  );
  assert.equal(result.valid, true);
  assert.equal(result.data.title, "!?!");
});

test("creates without compose still require a title and keep today's errors", async () => {
  const { validateCreateTaskBody } = validators();
  for (const body of [
    { project_id: 15 },
    { project_id: 15, prompt: "broken pdf link on inne site" },
    { project_id: 15, compose: false, prompt: "broken pdf link on inne site" },
    { project_id: 15, compose: true },
  ]) {
    const result = validateCreateTaskBody(body, null);
    assert.equal(result.valid, false, JSON.stringify(body));
    assert.equal((await result.response.json()).details.field, "title");
  }
});

test("compose and prompt fields are type-checked", async () => {
  const { validateCreateTaskBody } = validators();
  for (const [field, body] of [
    ["compose", { project_id: 15, title: "T", compose: "yes" }],
    ["prompt", { project_id: 15, title: "T", prompt: 7 }],
    ["custom_instructions", { project_id: 15, title: "T", custom_instructions: [] }],
  ]) {
    const result = validateCreateTaskBody(body, null);
    assert.equal(result.valid, false, field);
    assert.equal((await result.response.json()).field, field);
  }
});

test("composeCreate returns the writer draft and merges suggested properties", async () => {
  const { composeCreate } = composeHelper();
  const calls = [];
  const result = await composeCreate({
    projectId: 15,
    userId: 6,
    agentId: "agent",
    title: "Broken pdf link on inne site",
    titleWasExplicit: false,
    description: "broken pdf link on inne site",
    prompt: "broken pdf link on inne site",
    customInstructions: "keep it short",
    priorityWasExplicit: false,
    estimateWasExplicit: false,
    existingLabels: ["label-bug"],
    generateDraft: async (body, userId, agentId, signal, teamScope) => {
      calls.push({ body, userId, agentId, aborted: signal?.aborted, teamScope });
      return {
        success: true,
        html: writerHtml,
        title: "Pricing page PDF link is dead",
        priority: 2,
        estimate: 3,
        labelIds: ["label-bug", "label-pricing"],
      };
    },
  });

  assert.equal(result.composed, true);
  assert.equal(result.title, "Pricing page PDF link is dead");
  assert.equal(result.description, writerHtml);
  assert.equal(result.priority, 2);
  assert.equal(result.estimate, 3);
  assert.deepEqual(result.labelIds, ["label-bug", "label-pricing"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.aiMode, "AiTaskWriter");
  assert.equal(calls[0].body.PROMPT, "broken pdf link on inne site");
  assert.equal(calls[0].body.taskTitle, "");
  assert.equal(calls[0].body.customInstructions, "keep it short");
  assert.equal(calls[0].aborted, false);
});

test("composeCreate keeps explicit priority and estimate over writer suggestions", async () => {
  const { composeCreate } = composeHelper();
  const result = await composeCreate({
    projectId: 15,
    userId: 6,
    title: "Explicit ticket",
    titleWasExplicit: true,
    description: "note",
    priorityWasExplicit: true,
    estimateWasExplicit: true,
    existingLabels: [],
    generateDraft: async () => ({ success: true, html: writerHtml, title: null, priority: 1, estimate: 6 }),
  });
  assert.equal(result.composed, true);
  assert.equal(result.title, "Explicit ticket");
  assert.equal(result.priority, undefined);
  assert.equal(result.estimate, undefined);
});

test("composeCreate never throws when the writer fails", async () => {
  const { composeCreate } = composeHelper();
  const failures = [
    {
      name: "allowance 429",
      generateDraft: async () => {
        throw new Error("AI allowance reached for this month (429)");
      },
    },
    { name: "provider 502", generateDraft: async () => { throw new Error("Upstream provider returned 502"); } },
    {
      name: "timeout",
      generateDraft: async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    },
    { name: "disabled AI", generateDraft: async () => ({ success: false, error: "This AI feature is turned off for your team" }) },
    { name: "empty draft", generateDraft: async () => ({ success: true, html: "   ", title: null }) },
  ];

  for (const failure of failures) {
    const result = await composeCreate({
      projectId: 15,
      userId: 6,
      title: "Broken pdf link on inne site",
      titleWasExplicit: false,
      description: "broken pdf link on inne site",
      prompt: "broken pdf link on inne site",
      priorityWasExplicit: false,
      estimateWasExplicit: false,
      existingLabels: ["label-bug"],
      generateDraft: failure.generateDraft,
    });
    assert.equal(result.composed, false, failure.name);
    assert.equal(typeof result.compose_fallback_reason, "string", failure.name);
    assert.ok(result.compose_fallback_reason.length > 0, failure.name);
    assert.equal(result.title, "Broken pdf link on inne site", failure.name);
    assert.equal(result.description, "broken pdf link on inne site", failure.name);
    assert.deepEqual(result.labelIds, ["label-bug"], failure.name);
  }
});

test("compose with a rough prompt creates an enriched ticket without a title", async () => {
  const tool = taskCreate(aiStubs(async () => ({
    success: true,
    html: writerHtml,
    title: "Pricing page PDF link is dead",
    priority: 2,
    estimate: 3,
    labelIds: ["label-pricing"],
  })));

  const response = await tool.post({ compose: true, prompt: "broken pdf link on pricing page", labels: ["bug"] }, 15);
  const body = await response.json();

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.success, true);
  assert.equal(body.message, "Task created successfully");
  assert.equal(body.composed, true);
  assert.equal(body.compose_fallback_reason, undefined);
  assert.equal(tool.calls.writes.length, 1);
  const written = tool.calls.writes[0];
  assert.equal(written.title, "Pricing page PDF link is dead");
  assert.equal(written.description, writerHtml);
  assert.equal(written.priorityIndex, 2);
  assert.equal(written.estimateIndex, 3);
  assert.deepEqual(written.labels, ["label-bug", "label-pricing"]);
});

test("a failing Task Writer still saves the raw note with HTTP 200", async () => {
  for (const generateTaskWriterDraft of [
    async () => { throw new Error("AI allowance reached for this month (429)"); },
    async () => { throw new Error("Provider unavailable"); },
    async () => ({ success: false, error: "This AI feature is turned off for your team" }),
  ]) {
    const tool = taskCreate(aiStubs(generateTaskWriterDraft));
    const response = await tool.post({ compose: true, prompt: "rough note about a broken pdf link on pricing page" }, 15);
    const body = await response.json();

    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.success, true);
    assert.equal(body.composed, false);
    assert.equal(typeof body.compose_fallback_reason, "string");
    assert.equal(tool.calls.writes.length, 1);
    assert.equal(tool.calls.writes[0].title, "Rough note about a broken pdf link on pricing page");
    assert.equal(tool.calls.writes[0].description, "<p>rough note about a broken pdf link on pricing page</p>");
  }
});

test("creates without compose never invoke Task Writer and still require a title", async () => {
  const tool = taskCreate(aiStubs(async () => {
    throw new Error("Task Writer must not run without compose");
  }));

  const missingTitle = await tool.post({ prompt: "rough note" }, 15);
  assert.equal(missingTitle.status, 400);
  assert.equal((await missingTitle.json()).details.field, "title");

  const plain = await tool.post({ title: "Plain ticket", description: "Plain description" }, 15);
  const body = await plain.json();
  assert.equal(plain.status, 200, JSON.stringify(body));
  assert.equal(body.composed, undefined);
  assert.equal(tool.calls.writes[0].title, "Plain ticket");
  assert.equal(tool.calls.writes[0].description, "<p>Plain description</p>");
});

test("a dry run with compose reports the raw note and calls no model", async () => {
  const tool = taskCreate(aiStubs(async () => {
    throw new Error("Task Writer must not run on a dry run");
  }));

  const response = await tool.post({ compose: true, prompt: "broken pdf link on inne site", dry_run: true }, 15);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.dry_run, true);
  assert.equal(body.would.title, "Broken pdf link on inne site");
  assert.equal(tool.calls.writes.length, 0);
});

test("composeCreate gives up on a writer that never settles and falls back", async () => {
  const { composeCreate } = composeHelper();
  const started = Date.now();
  const result = await composeCreate({
    projectId: 15,
    userId: 6,
    title: "Broken pdf link on inne site",
    titleWasExplicit: false,
    description: "broken pdf link on inne site",
    prompt: "broken pdf link on inne site",
    priorityWasExplicit: false,
    estimateWasExplicit: false,
    existingLabels: ["label-bug"],
    timeoutMs: 20,
    generateDraft: () => new Promise(() => {}),
  });

  assert.equal(result.composed, false);
  assert.match(result.compose_fallback_reason, /timed out after 20ms/);
  assert.equal(result.title, "Broken pdf link on inne site");
  assert.equal(result.description, "broken pdf link on inne site");
  assert.deepEqual(result.labelIds, ["label-bug"]);
  assert.ok(Date.now() - started < 2000);
});

test("an idempotent replay returns the cached response without composing again", async () => {
  const cache = new Map();
  let composed = 0;
  const tool = taskCreate({
    ...aiStubs(async () => {
      composed += 1;
      return {
        success: true,
        html: writerHtml,
        title: "Pricing page PDF link is dead",
        priority: 2,
        estimate: 3,
        labelIds: ["label-pricing"],
      };
    }),
    "@/lib/mcp/idempotency/idempotencyStore": {
      normalizeIdempotencyKey: (key) => key ?? null,
      withIdempotency: async (_operation, _user, _key, body, write) => {
        const cacheKey = JSON.stringify(body);
        if (cache.has(cacheKey)) {
          return { ...cache.get(cacheKey), idempotent_replayed: true };
        }
        const value = await write();
        cache.set(cacheKey, value);
        return value;
      },
      IdempotencyAccessError: class extends Error {},
      IdempotencyInProgressError: class extends Error {},
    },
  });

  const fields = { compose: true, prompt: "broken pdf link on pricing page" };
  const first = await tool.post(fields, 15);
  const firstBody = await first.json();
  const second = await tool.post(fields, 15);
  const secondBody = await second.json();

  assert.equal(first.status, 200, JSON.stringify(firstBody));
  assert.equal(second.status, 200, JSON.stringify(secondBody));
  assert.equal(firstBody.composed, true);
  assert.equal(secondBody.composed, true);
  assert.equal(secondBody.idempotent_replayed, true);
  assert.deepEqual(secondBody.task, firstBody.task);
  assert.equal(composed, 1);
  assert.equal(tool.calls.writes.length, 1);
});

test("an explicit brain label wins over the one the writer suggests", async () => {
  const { composeCreate } = composeHelper();
  const result = await composeCreate({
    projectId: 15,
    userId: 6,
    title: "Explicit brain label",
    titleWasExplicit: true,
    description: "note",
    priorityWasExplicit: false,
    estimateWasExplicit: false,
    existingLabels: ["brain-hard"],
    generateDraft: async () => ({
      success: true,
      html: writerHtml,
      title: null,
      labelIds: ["brain-medium", "label-pricing"],
      brainLabelIds: ["brain-light", "brain-medium", "brain-hard"],
    }),
  });

  assert.equal(result.composed, true);
  assert.deepEqual(result.labelIds, ["brain-hard", "label-pricing"]);
});

test("composeCreate carries the writer custom field values", async () => {
  const { composeCreate } = composeHelper();
  const customFields = [{ fieldId: "cf-severity", value: "high" }, { fieldId: "cf-points", value: 3 }];
  const result = await composeCreate({
    projectId: 15,
    userId: 6,
    title: "Broken pdf link on inne site",
    titleWasExplicit: false,
    description: "broken pdf link on inne site",
    prompt: "broken pdf link on inne site",
    priorityWasExplicit: false,
    estimateWasExplicit: false,
    existingLabels: [],
    generateDraft: async () => ({ success: true, html: writerHtml, title: "Pricing page PDF link is dead", customFields }),
  });

  assert.equal(result.composed, true);
  assert.deepEqual(result.customFields, customFields);
});

test("writer custom field values are saved after the composed ticket is created", async () => {
  const saved = [];
  const tool = taskCreate({
    ...aiStubs(async () => ({
      success: true,
      html: writerHtml,
      title: "Pricing page PDF link is dead",
      customFields: [{ fieldId: "cf-severity", value: "high" }],
    })),
    "@/utils/controllers/customFields": {
      saveWriterCustomFieldValues: async (taskId, values) => {
        saved.push({ taskId, values });
      },
    },
  });

  const response = await tool.post({ compose: true, prompt: "broken pdf link on pricing page" }, 15);
  const body = await response.json();

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(tool.calls.writes.length, 1);
  assert.deepEqual(saved, [{ taskId: 42, values: [{ fieldId: "cf-severity", value: "high" }] }]);
});

test("a failing custom field save still returns the created ticket with HTTP 200", async () => {
  const tool = taskCreate({
    ...aiStubs(async () => ({
      success: true,
      html: writerHtml,
      title: "Pricing page PDF link is dead",
      customFields: [{ fieldId: "cf-severity", value: "high" }],
    })),
    "@/utils/controllers/customFields": {
      saveWriterCustomFieldValues: async () => {
        throw new Error("custom field storage unavailable");
      },
    },
  });

  const response = await tool.post({ compose: true, prompt: "broken pdf link on pricing page" }, 15);
  const body = await response.json();

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.success, true);
  assert.equal(body.task.id, 42);
  assert.equal(body.composed, true);
  assert.equal(tool.calls.writes.length, 1);
});

test("a whitespace-only description falls back to the prompt note", () => {
  const { validateCreateTaskBody } = validators();
  const result = validateCreateTaskBody(
    { project_id: 15, compose: true, prompt: "broken pdf link on pricing page", description: "   " },
    null
  );
  assert.equal(result.valid, true);
  assert.equal(result.data.description, "<p>broken pdf link on pricing page</p>");
});
