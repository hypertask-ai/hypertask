const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { load } = require("./task-route-loader.cjs");

const shared = { cache: new Map() };
const registry = loadModule("src/lib/mcp/registry/attachments.ts", {}, shared);
const validation = loadModule("src/lib/mcp-server/validations/attachment.validation.ts", {}, shared);
const { attachmentFileFieldsSchema, attachmentsUploadOperation: upload } = registry;
const FILE = { filename: "evidence.png", content_type: "image/png", data: "iVBORw0KGgo=" };
const bytes = Buffer.from(FILE.data, "base64");

function route() {
  const lookups = [];
  const handlers = load("src/lib/mcp/operations/tasks/attachments/operation.ts", {
    "@/lib/mcp/auth": { validateMcpAuth: async () => ({ user: { id: 985 }, teamScope: null }), checkMcpRateLimit: async () => null },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, reportServerFault() {} },
    "@/lib/prisma": { default: {
      attachment: { findFirst: async ({ where }) => where.id === 9 ? { fileName: FILE.filename, fileType: FILE.content_type, fileSize: "8", fileSource: "https://files.example/9" } : null },
      description: { findUnique: async () => ({ id: "description-1" }) },
    } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: async (_user, ids) => (lookups.push(ids), { id: 1, projectId: 15 }), taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/attachments/safeFetch": { McpAttachmentFetchError: class extends Error {}, safeFetchAttachmentUrl: async () => ({ buffer: bytes, contentType: FILE.content_type }) },
    "@/lib/mcp/attachments/storeBatch": { AttachmentBatchError: class extends Error {}, AttachmentInputRefusalError: class extends Error {} },
    "@/lib/mcp/attachments/storeLockedBatch": { storeAttachmentBatchWithTargetLock: async (_db, files) => files.map((file, index) => ({ id: index + 9, fileName: file.filename, fileType: file.contentType, fileSize: file.buffer.length, fileSource: "https://files.example/9" })) },
    "@/lib/realtime/server": { broadcastTaskChange() {}, broadcastTaskComment() {} },
  });
  const url = "http://localhost/api/mcp/tasks/attachments";
  return {
    lookups,
    get: (query) => handlers.GET(new NextRequest(`${url}?${query}`)),
    post: (body) => handlers.POST(new NextRequest(url, { method: "POST", body: JSON.stringify(body) })),
  };
}

test("MCP attachment schemas are the registry schemas", () => {
  for (const [field, schema] of Object.entries(attachmentFileFieldsSchema.shape)) {
    assert.equal(validation.AttachmentFileSchema.shape[field], schema);
  }
  const shape = validation.getAttachFilesBaseSchema().shape;
  assert.equal(shape.files, validation.attachmentFilesSchema);
  assert.equal(shape.comment_id, upload.requestExtraFields.comment_id);
  assert.equal(shape.inline_images, upload.requestExtraFields.inline_images);
  assert.equal(validation.AttachFilesInputSchema.safeParse({ task_id: "1", files: [FILE] }).success, true);
});

test("upload route keeps its legacy coercion, response and refusals", async () => {
  const { lookups, post } = route();
  const created = await post({ task_id: null, ticket_number: " HTPR-1 ", project_id: 15, comment_id: null, files: [FILE] });
  const body = await created.json();
  assert.equal(created.status, 200);
  assert.deepEqual(body, { success: true, attachment_status: "complete", attachments: [{ id: 9, fileName: "evidence.png", fileType: "image/png", fileSize: 8, url: "https://files.example/9" }] });
  assert.deepEqual(upload.response.parse(body), body);
  assert.deepEqual(lookups, [{ task_id: null, ticket_number: "HTPR-1", unique_index: null, project_id: 15 }]);
  for (const [input, error] of [
    [{ id: 1, inline_images: "no" }, "Unknown request field: id"],
    [{ inline_images: null }, "inline_images must be a boolean"],
    [{ files: [FILE] }, "Provide exactly one of task_id, ticket_number, or (project_id + unique_index)"],
    [{ task_id: "1", files: [] }, "task_id must be a positive integer"],
    [{ ticket_number: "HTPR 1", project_id: 0 }, "Invalid ticket_number format"],
    [{ unique_index: 1.5, project_id: 15 }, "unique_index must be a positive integer"],
    [{ unique_index: 1, project_id: 0 }, "project_id must be a positive integer"],
    [{ task_id: 1, comment_id: 0 }, "comment_id must be a positive integer when provided"],
    [{ task_id: 1 }, "files must be a non-empty array"],
    [{ task_id: 1, files: [] }, "files must contain at least one item"],
    [{ task_id: 1, files: Array(11).fill(FILE) }, "At most 10 files per request"],
    [{ task_id: 1, files: [{ ...FILE, size: 8 }] }, "Unknown files[0] field: size"],
  ]) {
    const refused = await post(input);
    assert.deepEqual([refused.status, await refused.json()], [400, { success: false, error }]);
  }
  const tooLarge = await post({ task_id: 1, comment_id: 1e20, files: [FILE] });
  assert.deepEqual([tooLarge.status, (await tooLarge.json()).code], [400, "invalid_field"]);
});

test("download route keeps its bytes and refusals", async () => {
  const { get } = route();
  const downloaded = await get("task_id=1&attachment_id=9");
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
  for (const query of ["", "task_id=1", "task_id=0&attachment_id=9", "task_id=1&attachment_id=1.5"]) {
    const refused = await get(query);
    assert.deepEqual([refused.status, await refused.json()], [400, { success: false, error: "task_id and attachment_id must be positive integers." }]);
  }
  const tooLarge = await get("task_id=1&attachment_id=99999999999");
  assert.deepEqual([tooLarge.status, (await tooLarge.json()).code], [400, "invalid_field"]);
  const missing = await get("task_id=1&attachment_id=8");
  assert.deepEqual([missing.status, await missing.json()], [404, { success: false, error: "Attachment not found or access denied" }]);
});
