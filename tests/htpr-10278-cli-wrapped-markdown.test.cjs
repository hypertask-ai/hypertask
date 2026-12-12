const assert = require("node:assert/strict");
const test = require("node:test");

const { loadModule } = require("./helpers/loadModule.cjs");

const { formatRichTextInput } = loadModule(
  "src/utils/helperFunctions/markdownToHtml.ts"
);

const CLI_WRAPPED =
  "<p>**Problem** Six unauthorized charges</p><p>## Next steps\n- One\n- Two</p>";

test("CLI paragraph-wrapped markdown renders as rich HTML", () => {
  const html = formatRichTextInput(CLI_WRAPPED);

  assert.ok(html.includes("<strong>Problem</strong>"), html);
  assert.ok(html.includes("<h2>Next steps</h2>"), html);
  assert.ok(html.includes("<ul>"), html);
  assert.ok(html.includes("<p>One</p>") && html.includes("<p>Two</p>"), html);
  assert.ok(!html.includes("**Problem**"), html);
  assert.ok(!html.includes("## Next steps"), html);
  assert.ok(!html.includes("- One"), html);
});

test("CLI-wrapped markdown joins line breaks inside a paragraph", () => {
  const html = formatRichTextInput("<p>## Head\n**bold**</p>");

  assert.ok(html.includes("<h2>Head</h2>"), html);
  assert.ok(html.includes("<strong>bold</strong>"), html);
});

test("real rich HTML is preserved untouched", () => {
  assert.equal(
    formatRichTextInput("<p><strong>Already</strong> HTML</p>"),
    "<p><strong>Already</strong> HTML</p>"
  );
  assert.equal(
    formatRichTextInput('<p class="lead">**Problem** stays</p>'),
    '<p class="lead">**Problem** stays</p>'
  );
});

test("plain bare paragraphs stay as they are", () => {
  assert.equal(
    formatRichTextInput("<p>Just plain text</p>"),
    "<p>Just plain text</p>"
  );
});

test("explicit html content type keeps markdown literal", () => {
  assert.equal(
    formatRichTextInput("<p>**literal**</p>", "html"),
    "<p>**literal**</p>"
  );
});

test("explicit HTML line breaks survive unwrapping as hard breaks", () => {
  const html = formatRichTextInput(
    "<p>**Status**<br>First line<br/>Second line<br />Third line</p>"
  );

  assert.ok(html.includes("<strong>Status</strong>"), html);
  assert.equal((html.match(/<br\s*\/?>/g) || []).length, 3, html);
  assert.ok(
    html.includes("<br>First line<br>Second line<br>Third line") ||
      html.includes("<br>\nFirst line<br>\nSecond line<br>\nThird line"),
    html
  );
});

test("HTML entities in a wrapped paragraph are decoded once", () => {
  const html = formatRichTextInput("<p>`a &amp; b`</p>");

  assert.ok(html.includes("<code>a &amp; b</code>"), html);
  assert.ok(!html.includes("&amp;amp;"), html);
  assert.ok(!html.includes("a & b"), html);
});

test("entity decoding does not double decode nested escapes", () => {
  const html = formatRichTextInput("<p>`a &amp;lt; b`</p>");

  assert.ok(html.includes("a &amp;lt; b"), html);
  assert.ok(!html.includes("a &amp;amp;lt; b"), html);
});
