const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const report = "<h1>QA report</h1><table><thead><tr><th>Case</th><th>Result</th></tr></thead>" +
  "<tbody><tr><td>Clear the marker</td><td>PASS</td></tr><tr><td>Cell | pipe</td><td>PASS</td></tr></tbody></table>" +
  "<pre><code>hypertask pages get 1</code></pre>";

test("a markdown read of an HTML page keeps its table and code block", () => {
  const { htmlToMarkdownWithTables } = loadModule("src/utils/controllers/pages/htmlToMarkdown.ts");
  const markdown = htmlToMarkdownWithTables(report);
  assert.match(markdown, /^\| Case\s+\| Result \|$/m);
  assert.match(markdown, /^\| ---\s+\| ---\s+\|$/m);
  assert.match(markdown, /^\| Clear the marker \| PASS \|$/m);
  assert.match(markdown, /^\| Cell \\\| pipe \| PASS \|$/m);
  assert.match(markdown, /```\nhypertask pages get 1\n```/);
});

test("the table export renders back to the same cells", () => {
  const { htmlToMarkdownWithTables } = loadModule("src/utils/controllers/pages/htmlToMarkdown.ts");
  const { markdownToHtml } = loadModule("src/utils/helperFunctions/markdownToHtml.ts");
  const html = markdownToHtml(htmlToMarkdownWithTables(report));
  for (const cell of ["Case", "Result", "Clear the marker", "PASS", "Cell | pipe"]) {
    assert.ok(html.includes(`<td>${cell}</td>`) || html.includes(`<th>${cell}</th>`), `${cell} survived the round trip`);
  }
  assert.equal((html.match(/<tr>/g) ?? []).length, 3);
});

test("a table caption and a nested table keep their text without extra columns", () => {
  const { htmlToMarkdownWithTables } = loadModule("src/utils/controllers/pages/htmlToMarkdown.ts");
  const markdown = htmlToMarkdownWithTables(
    '<table><caption>All amounts in USD</caption><thead><tr><th>Case</th><th>Result</th></tr></thead>' +
    '<tbody><tr><td>Outer</td><td><table><tr><th>In</th><th>Val</th></tr></table></td></tr></tbody></table>'
  );
  assert.match(markdown, /^All amounts in USD$/m);
  assert.match(markdown, /^\| Case \| Result \|$/m);
  const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
  assert.equal(rows.length, 3);
  assert.match(rows[2], /^\| Outer \| \\?\| In/);
  assert.equal((rows[2].match(/(?<!\\)\|/g) ?? []).length, 3);
});

test("the legacy markdown converter keeps table text", () => {
  const { htmlToMarkdown } = loadModule("src/utils/controllers/pages/htmlToMarkdown.ts");
  const markdown = htmlToMarkdown(report);
  assert.doesNotMatch(markdown, /\| Case/);
  assert.match(markdown, /Clear the marker/);
});

test("page reads preserve markdown tables, raw HTML, and HTML canvases", async () => {
  const { wrapHtmlCanvas } = loadModule("src/utils/controllers/pages/htmlCanvas.ts");
  let contentHtml = report;
  const { GET } = loadModule("src/lib/mcp/operations/pages/get/operation.ts", {
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/utils/controllers/pages/standalonePagesEnabled": { standalonePagesEnabled: async () => true },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (run) => run },
    "@/lib/mcp/auth": {
      validateMcpAuth: async () => ({ user: { id: 6 } }),
      checkMcpRateLimit: async () => null,
    },
    "@/utils/controllers/pages/pageService": { getPage: async () => ({ publicId: "report", projectId: 15, contentHtml }) },
    "@/lib/mcp/operations/pages/helpers": {
      canAccessProject: async () => true,
      resolvePageIdentifierAlias: () => ({ identifier: { publicId: "report" }, field: "id" }),
    },
  });
  for (const format of ["markdown", "html"]) {
    const response = await GET({ nextUrl: new URL(`https://fixture.invalid/?id=report&format=${format}`) });
    assert.equal(response.status, 200);
    const { page } = await response.json();
    assert.equal(page.content_type, format);
    if (format === "html") assert.equal(page.content, report);
    else {
      assert.match(page.content, /^\| Clear the marker \| PASS \|$/m);
      assert.match(page.content, /```\nhypertask pages get 1\n```/);
    }
  }
  contentHtml = wrapHtmlCanvas(report);
  const response = await GET({ nextUrl: new URL("https://fixture.invalid/?id=report") });
  assert.equal(response.status, 200);
  const { page } = await response.json();
  assert.equal(page.content_type, "html_canvas");
  assert.equal(page.content, report);
});

test("create names the page type it stored", () => {
  const source = read("src/lib/mcp/operations/pages/create/operation.ts");
  assert.match(source, /const storedContentType = await storedPageContentType\(/);
  assert.match(source, /content_type: storedContentType,/);
});
