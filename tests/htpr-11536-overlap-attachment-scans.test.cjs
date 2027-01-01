const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const key = "uploads/shared-image.png";
const host = "https://files.example.test/";
const fileSource = `${host}${key}`;

function harness({ descriptions = [], comments = [], pages = [], gate = Promise.resolve() } = {}) {
  const started = [];
  const scan = (name, rows) => ({
    findMany: async () => {
      started.push(name);
      await gate;
      return rows;
    },
  });
  const { getAccessibleAttachmentKey } = loadModule("src/utils/controllers/tasks/getAccessibleAttachmentKey.ts", {
    "@/lib/prisma": { default: {
      attachment: { findMany: async () => [] },
      description: scan("description", descriptions),
      comment: scan("comment", comments),
      page: scan("page", pages),
    } },
    "@/lib/storage/hypertasksS3": {
      parseHypertasksStorageKeyFromUrl: (url) => url.startsWith(host) ? url.slice(host.length) : null,
    },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/utils/controllers/urls/extractUrlsFromContent": {
      extractUrlsFromContent: (content) => [{ urlString: content }],
    },
    "@/utils/controllers/pages/htmlCanvas": { decodeHtmlPayloadServer: (value) => value },
  });
  return { started, open: () => getAccessibleAttachmentKey(fileSource, 7) };
}

test("description and comment scans both start before either finishes", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { started, open } = harness({ comments: [{ text: fileSource }], gate });

  const result = open();
  await new Promise(setImmediate);
  const startedWhileBlocked = [...started];
  release();

  assert.equal(await result, key);
  assert.deepEqual(startedWhileBlocked.sort(), ["comment", "description"]);
});

for (const [source, rows] of [
  ["description", { descriptions: [{ content: fileSource }] }],
  ["comment", { comments: [{ text: fileSource }] }],
]) {
  test(`a ${source} that references the file allows it without scanning pages`, async () => {
    const { started, open } = harness(rows);

    assert.equal(await open(), key);
    assert.equal(started.includes("page"), false);
  });
}

for (const [label, contentHtml, expected] of [
  ["allows a file the page references", fileSource, key],
  ["refuses a file no page references", `${fileSource}.other`, null],
]) {
  test(`without an exact description or comment match, the page scan ${label}`, async () => {
    const { started, open } = harness({
      descriptions: [{ content: `${fileSource}.other` }],
      comments: [{ text: `${fileSource}.other` }],
      pages: [{ contentHtml }],
    });

    assert.equal(await open(), expected);
    assert.equal(started.at(-1), "page");
    assert.equal(started.filter((name) => name === "page").length, 1);
  });
}
