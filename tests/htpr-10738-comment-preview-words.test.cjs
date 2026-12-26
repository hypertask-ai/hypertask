const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loader, React } = require("./helpers/htpr-7260-ui.cjs");

const preview = (text, live) => {
  const { window } = new JSDOM();
  const plain = (html) => new window.DOMParser().parseFromString(html, "text/html").body.textContent;
  const Preview = loader({
    "@/hooks/General/useHydrated": { useHydrated: () => live },
    "@/lib/contexts/CommentsContext": { useCommentsContext: () => ({ comment: { text } }) },
    "@/utils/helperFunctions/helperFunctions": { convertToPlain: plain },
  })("src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CollapsedCommentPreview.tsx").default;
  return new JSDOM(renderToStaticMarkup(React.createElement(Preview))).window.document.body.textContent;
};

for (const [html, words] of [
  ["<p>Three points:</p><ul><li><p>One</p></li><li><p>Two</p></li></ul>", "Three points: One Two"],
  ["<h2>Heading in a comment</h2><p>This sentence</p>", "Heading in a comment This sentence"],
  ["<p>Two lines<br>in one</p>", "Two lines in one"],
  ["<p>Half<strong>bold</strong> word</p>", "Halfbold word"],
]) {
  test(`a short comment preview reads "${words}" in the first picture and afterwards`, () => {
    assert.equal(preview(html, false), words);
    assert.equal(preview(html, true), words);
  });
}

test("a short comment preview leaves out a tag that was cut off", () => {
  assert.equal(preview("<p>Safe</p><script", false), "Safe");
});
