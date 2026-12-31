const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const plain = (value) => JSON.parse(JSON.stringify(value));
const link = (urlString, extra = {}) => ({ TaskId: 7, urlString, title: urlString, ...extra });
const file = (urlString, extra = {}) => link(urlString, { Attachment: true, attachmentType: "image/png", ...extra });

function harness({ existingUrls = [], existingAttachments = [], description = { id: "desc" }, sizes = {}, reads } = {}) {
  const calls = [];
  const record = (name, result) => async (args) => {
    calls.push({ name, args });
    return typeof result === "function" ? result(args) : result;
  };
  const count = ({ data }) => ({ count: data.length });
  const db = {
    url: {
      findMany: record("url.findMany", () => reads?.urls ?? existingUrls),
      update: record("url.update", {}),
      delete: record("url.remove", {}),
      create: record("url.create", {}),
      createMany: record("url.createMany", count),
    },
    description: { findFirst: record("description.findFirst", () => reads?.description ?? description) },
    attachment: {
      findMany: record("attachment.findMany", existingAttachments),
      deleteMany: record("attachment.removeMany", { count: 0 }),
      create: record("attachment.create", {}),
      createMany: record("attachment.createMany", count),
    },
  };
  const { addIntoTaskDesc } = loadModule("src/utils/controllers/urls/addIntoTaskDesc.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false },
    "@/lib/storage/verifyTaskAttachmentLinks": { verifyTaskAttachmentLinks: async () => new Map(Object.entries(sizes)) },
    "@/lib/attachments/measuredSize": loadModule("src/lib/attachments/measuredSize.ts", {}),
    "@/lib/attachments/urlRowData": loadModule("src/lib/attachments/urlRowData.ts", {}),
  });
  return {
    calls,
    named: (name) => calls.filter((call) => call.name === name),
    put: (urls) => addIntoTaskDesc(urls, 7, "PUT", undefined, { actorUserId: 42 }),
  };
}

test("new attachments and URLs are saved with one insert each", async () => {
  const h = harness({
    existingAttachments: [{ id: 5, fileSource: "kept.png" }],
    sizes: { "a.png": 2048 },
  });
  const result = await h.put([
    file("a.png", { fileSize: 1 }),
    file("b.png", { fileSize: 300 }),
    file("kept.png"),
    link("https://example.com"),
  ]);
  assert.deepEqual(plain(result), { status: 200, json: { success: true } });
  assert.deepEqual(h.named("description.findFirst").map(({ args }) => plain(args)), [
    { where: { taskId: 7 }, select: { id: true } },
  ]);
  assert.deepEqual(h.named("attachment.createMany").map(({ args }) => plain(args.data)), [[
    { fileType: "image/png", fileSource: "a.png", fileName: "a.png", fileSize: "2048", descriptionId: "desc", taskId: 7 },
    { fileType: "image/png", fileSource: "b.png", fileName: "b.png", fileSize: "300", descriptionId: "desc", taskId: 7 },
  ]]);
  assert.deepEqual(h.named("url.createMany").map(({ args }) => plain(args.data)), [[
    { urlString: "a.png", TaskId: 7, title: "a.png", Attachment: true },
    { urlString: "b.png", TaskId: 7, title: "b.png", Attachment: true },
    { urlString: "kept.png", TaskId: 7, title: "kept.png", Attachment: true },
    { urlString: "https://example.com", TaskId: 7, title: "https://example.com", Attachment: false },
  ]]);
  assert.equal(h.named("attachment.create").length, 0);
  assert.equal(h.named("url.create").length, 0);
});

test("nothing new means no insert", async () => {
  const h = harness({ existingUrls: [{ id: 1, TaskId: 7, commentId: null, urlString: "https://example.com", Attachment: false }] });
  const result = await h.put([link("https://example.com")]);
  assert.equal(result.json.success, true);
  assert.equal(h.named("url.update").length, 1);
  assert.equal(h.named("attachment.createMany").length, 0);
  assert.equal(h.named("url.createMany").length, 0);
});

test("a task without a description saves URLs but no attachments", async () => {
  const h = harness({ description: null });
  const result = await h.put([file("a.png")]);
  assert.equal(result.json.success, true);
  assert.equal(h.named("attachment.createMany").length, 0);
  assert.equal(h.named("url.createMany").length, 1);
});

test("the URL and description reads overlap before any write", async () => {
  const urls = Promise.withResolvers();
  const description = Promise.withResolvers();
  const h = harness({ reads: { urls: urls.promise, description: description.promise } });
  const pending = h.put([file("a.png")]);
  await settle();
  assert.deepEqual(h.calls.map(({ name }) => name).sort(), ["description.findFirst", "url.findMany"]);
  urls.resolve([]);
  await settle();
  assert.equal(h.calls.length, 2);
  description.resolve({ id: "desc" });
  assert.equal((await pending).json.success, true);
});
