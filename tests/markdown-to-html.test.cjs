const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(path.join(root, "tests/markdown-to-html.test.cjs"), {
  interopDefault: true,
  alias: { "@": path.join(root, "src") },
});
const {
  formatRichTextInput,
  hasMarkdownStructure,
  markdownToHtml,
  renderMarkdownImage,
} = jiti(path.join(root, "src/utils/helperFunctions/markdownToHtml.ts"));
const { validateCreateTaskBody } = jiti(
  path.join(root, "src/lib/mcp/tasks/validators.ts")
);
const { normalizeBlockHtml } = jiti(
  path.join(root, "src/lib/mcp/normalizeBlockHtml.ts")
);

test("converts markdown to sanitized rich HTML", () => {
  assert.equal(markdownToHtml("hello world"), "<p>hello world</p>");

  assert.ok(markdownToHtml("**bold**").includes("<strong>bold</strong>"));
  assert.ok(markdownToHtml("`code`").includes("<code>code</code>"));

  const list = markdownToHtml("- one\n- two");
  assert.ok(list.includes("<ul>"));
  assert.ok(list.includes("<li><p>one</p></li>"));

  const link = markdownToHtml("[text](https://example.com)");
  assert.ok(link.includes('<a href="https://example.com">text</a>'));

  const image = markdownToHtml("![alt](https://example.com/x.png)");
  assert.ok(image.includes('<a href="https://example.com/x.png"'));
  assert.ok(!image.includes("<img"));

  assert.equal(renderMarkdownImage({ text: "pic2" }), "pic2");
  assert.equal(renderMarkdownImage({}), "");
  assert.equal(
    renderMarkdownImage({ href: "https://example.com/x.png", text: '"><script>' }),
    '<a href="https://example.com/x.png" target="_blank" rel="noopener noreferrer">&quot;&gt;&lt;script&gt;</a>'
  );

  const jsUrlLink = markdownToHtml("[bad](javascript:alert(1))");
  assert.equal(jsUrlLink, "<p><a>bad</a></p>");
  assert.ok(!jsUrlLink.includes("javascript:"));

  const rawHtmlAttempt = markdownToHtml(
    '<p>Hello<img src="https://example.com/x.png" onerror="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)" onclick="bad()">bad</a></p>'
  );
  assert.ok(!rawHtmlAttempt.includes("<script>"), "script tag must not survive as a live tag");
  assert.ok(!rawHtmlAttempt.includes('onerror="'), "onerror must not survive as a live attribute");
  assert.ok(!rawHtmlAttempt.includes("<img "), "img tag must not survive as a live tag");
  assert.ok(rawHtmlAttempt.includes("&lt;script&gt;"), "hostile markup is neutralized as escaped text, not dropped silently");
});

test("auto-detects structural markdown without changing HTML or plain prose", () => {
  const examples = [
    ["**bold**", "<strong>bold</strong>"],
    ["*italic*", "<em>italic</em>"],
    ["`inline`", "<code>inline</code>"],
    ["```js\nrun()\n```", "<pre><code"],
    ["# Heading", "<h1>Heading</h1>"],
    ["***", "<hr>"],
    ["line  \nnext", "<br>"],
    ["> quoted", "<blockquote>"],
    ["1. first\n2. second", "<ol>"],
    ["- first\n- second", "<ul>"],
    ["[safe](https://example.com)", '<a href="https://example.com">safe</a>'],
    ["![alt](https://example.com/image.png)", '<a href="https://example.com/image.png"'],
    ["~~removed~~", "<p>removed</p>"],
    ["| A | B |\n|---|---|\n| 1 | 2 |", "<table>"],
  ];

  for (const [input, expectedHtml] of examples) {
    assert.equal(hasMarkdownStructure(input), true, input);
    assert.ok(formatRichTextInput(input).includes(expectedHtml), input);
  }

  const plain = "Cost is 2 * 3 and the range is one - two";
  assert.equal(hasMarkdownStructure(plain), false);
  assert.equal(formatRichTextInput(plain), plain);
  assert.equal(formatRichTextInput("Contact foo@example.com"), "Contact foo@example.com");
  assert.equal(formatRichTextInput("Visit https://example.com"), "Visit https://example.com");
  assert.equal(formatRichTextInput("    indented prose"), "    indented prose");
  assert.equal(formatRichTextInput("\\*literal\\*"), "\\*literal\\*");

  const html = "<p><em>Keep</em> HTML **literal**</p>";
  assert.equal(hasMarkdownStructure(html), false);
  assert.equal(formatRichTextInput(html), html);
  assert.equal(
    formatRichTextInput("<p>Keep **literal** markdown</p>"),
    "<p>Keep <strong>literal</strong> markdown</p>"
  );
  assert.equal(formatRichTextInput("**literal**", "html"), "**literal**");
  assert.equal(formatRichTextInput("plain text", "markdown"), "<p>plain text</p>");

  const reviewComment = `**AI review:** APPROVE

The changed command usage is safe.

1. Task commands stay on task pages.
2. Kanban commands stay on boards.

\`\`\`text
No material findings.
\`\`\``;
  const renderedReview = formatRichTextInput(reviewComment);
  assert.match(renderedReview, /<strong>AI review:<\/strong>/);
  assert.match(renderedReview, /<ol>[\s\S]*<li><p>Task commands stay on task pages\.<\/p><\/li>/);
  assert.match(renderedReview, /<pre><code class="language-text">/);
  assert.ok(!renderedReview.includes("**"));

  const once = formatRichTextInput("**bold**");
  assert.equal(formatRichTextInput(once), once);

  const unsafeLink = formatRichTextInput("[bad](javascript:alert(1))");
  assert.equal(unsafeLink, "<p><a>bad</a></p>");
});

test("normalizes list items and rich-text mention links before storage", () => {
  assert.equal(
    normalizeBlockHtml(
      '<ol><li><strong>First</strong> item<ul><li>Nested</li></ul></li><li><p>Already wrapped</p></li></ol>'
    ),
    '<ol><li><p><strong>First</strong> item</p><ul><li><p>Nested</p></li></ul></li><li><p>Already wrapped</p></li></ol>'
  );
  assert.equal(
    normalizeBlockHtml(
      '<p><span data-type="mention" class="mention" data-id="HTPR-6009" data-label="task" projectid="15" uniqueindex="6009">HTPR-6009</span></p>'
    ),
    '<p><a href="https://app.hypertask.ai/detail/project-15/6009" data-type="mention" class="mention" data-id="HTPR-6009" data-label="task" projectid="15" uniqueindex="6009">HTPR-6009</a></p>'
  );
  assert.equal(
    normalizeBlockHtml(
      '<p><span data-type="mention" class="mention" data-id="page_abc" data-label="page">Roadmap</span></p>'
    ),
    '<p><a href="https://app.hypertask.ai/page/page_abc" data-type="mention" class="mention" data-id="page_abc" data-label="page">Roadmap</a></p>'
  );
  assert.equal(
    normalizeBlockHtml(
      '<p><span data-type=mention data-id=page_abc data-label=page>Roadmap</span></p>'
    ),
    '<p><a href="https://app.hypertask.ai/page/page_abc" data-type="mention" data-id="page_abc" data-label="page">Roadmap</a></p>'
  );

  const invalid = '<span data-type="mention" class="mention" data-id="HTPR-6009" data-label="task" projectid="15/evil" uniqueindex="6009">HTPR-6009</span>';
  assert.equal(normalizeBlockHtml(invalid), `<p>${invalid}</p>`);
});

test("task create normalizes inferred markdown to stored HTML", () => {
  const result = validateCreateTaskBody(
    {
      project_id: 15,
      title: "Agent report",
      description: "**Done**\n\n1. First\n2. Second",
    },
    null
  );

  assert.equal(result.valid, true);
  assert.equal(
    result.data.description,
    "<p><strong>Done</strong></p>\n<ol>\n<li><p>First</p></li>\n<li><p>Second</p></li>\n</ol>"
  );
});

test("quote lines stay quoted when the same input also carries HTML", () => {
  const mixed = 'See the <a href="https://example.com/a">link</a>\n\n> quoted line\n\nDone';
  assert.equal(
    formatRichTextInput(mixed),
    '<p>See the <a href="https://example.com/a">link</a></p><blockquote><p>quoted line</p></blockquote><p>Done</p>'
  );

  assert.equal(
    formatRichTextInput("Text\n> one\n> two\n\n<pre>&gt; not a quote</pre>"),
    "<p>Text</p><blockquote><p>one<br>two</p></blockquote>\n<pre>&gt; not a quote</pre>"
  );

  assert.equal(formatRichTextInput("<pre>\n> literal\n</pre>"), "<pre>\n> literal\n</pre>");
  assert.equal(
    formatRichTextInput("Line <b>x</b>\r\n\r\n> windows quote"),
    "<p>Line <b>x</b></p><blockquote><p>windows quote</p></blockquote>"
  );

  const codeWithBlankLine = formatRichTextInput("> note\n\n<pre>a\n\n> b\n</pre>");
  assert.ok(codeWithBlankLine.startsWith("<blockquote><p>note</p></blockquote>"), codeWithBlankLine);
  assert.ok(codeWithBlankLine.includes("<pre>a\n\n> b\n</pre>"), codeWithBlankLine);

  const emptyArrow = formatRichTextInput('<p class="a">\n>\ntext\n\n> q');
  assert.ok(emptyArrow.includes("\n>\ntext"), emptyArrow);
  assert.ok(emptyArrow.endsWith("<blockquote><p>q</p></blockquote>"), emptyArrow);

  assert.equal(formatRichTextInput("<p>Keep <b>this</b></p>"), "<p>Keep <b>this</b></p>");
  assert.equal(
    formatRichTextInput("<p>Before</p>\n> quoted\n<p>After</p>", "html"),
    "<p>Before</p>\n> quoted\n<p>After</p>"
  );

  const created = validateCreateTaskBody(
    {
      project_id: 15,
      title: "Agent report",
      description: "Fixed <b>now</b>\n\n> Keep this quote.",
    },
    null
  );
  assert.equal(created.valid, true);
  assert.equal(
    created.data.description,
    "<p>Fixed <b>now</b></p><blockquote><p>Keep this quote.</p></blockquote>"
  );
});
