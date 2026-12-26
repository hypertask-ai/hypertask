const { readRefactoredSource } = require("./helpers/taskDetailTestSources.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(path.join(root, "tests/figma-comment-preview.test.cjs"), {
  interopDefault: true,
  alias: { "@": path.join(root, "src") },
});
const { hasFigmaEmbed } = jiti(
  path.join(root, "src/utils/helperFunctions/hasFigmaEmbed.ts"),
);
const { isContentCarouselImage } = jiti(
  path.join(root, "src/utils/helperFunctions/isContentCarouselImage.ts"),
);

const source = (relativePath) =>
  readRefactoredSource(path.join(root, relativePath), "utf8");
const plain = (relativePath) =>
  fs.readFileSync(path.join(root, relativePath), "utf8");

test("detects stored Figma iframes on approved HTTPS hosts", () => {
  assert.equal(
    hasFigmaEmbed(
      '<p>Design</p><iframe src="https://www.figma.com/embed?url=https%3A%2F%2Fwww.figma.com%2Fdesign%2Fabc"></iframe>',
    ),
    true,
  );
  assert.equal(
    hasFigmaEmbed("<iframe title='Design' src='https://figma.com/embed?url=x'></iframe>"),
    true,
  );
});

test("does not flag ordinary or lookalike content", () => {
  for (const html of [
    "<p>figma is mentioned as text</p>",
    '<img src="https://www.figma.com/preview.png">',
    '<iframe src="http://www.figma.com/embed?url=x"></iframe>',
    '<iframe src="https://figma.com.evil.example/embed?url=x"></iframe>',
    '<iframe src="not-a-url-figma"></iframe>',
    "<p>ordinary comment</p>",
    "",
    null,
  ]) {
    assert.equal(hasFigmaEmbed(html), false, String(html));
  }
});

test("excludes Figma control thumbnails from the content-image carousel", () => {
  assert.equal(
    isContentCarouselImage({ closest: () => ({ dataset: {} }) }),
    false,
  );
  assert.equal(isContentCarouselImage({ closest: () => null }), true);
});

test("read-only comments never mount a full editor for Figma embeds", () => {
  const commentText = plain(
    "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentText.tsx",
  );
  const commentsContainer = plain(
    "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentsContainer.tsx",
  );
  const stackedBranch = commentText.indexOf("if (isCollapsed)");
  const editBranch = commentText.indexOf("if (isEditing)");

  assert.doesNotMatch(commentText, /PersistentFigmaComment/);
  assert.doesNotMatch(commentText, /hasFigmaEmbed/);
  assert.doesNotMatch(commentText, /data-persistent-figma-comment/);
  assert.doesNotMatch(commentText, /linkifyHtml/);
  assert.ok(stackedBranch > 0);
  assert.ok(
    commentText.indexOf("<Tiptap") > editBranch,
    "Tiptap may only mount inside the editing branch",
  );
  assert.match(commentText, /<InnerHTMLComment/);
  assert.match(commentText, /carouselAttachments=\{comment\.attachments\}/);
  assert.match(
    commentsContainer,
    /<CommentText \/>[\s\S]*comment\.attachments[\s\S]*<AttachmentView/,
    "the outer comment container must keep rendering standalone attachments",
  );
});

test("read-only comments swap stored figma iframes for inert cards", () => {
  const innerHtmlComment = plain(
    "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/InnerHTMLComment.tsx",
  );

  assert.match(innerHtmlComment, /replaceFigmaEmbedsWithPlaceholders/);
  assert.match(innerHtmlComment, /hydrateFigmaCards\(root, \{ openFileLinks: true \}\)/);
  assert.match(innerHtmlComment, /useEffect/);
  assert.doesNotMatch(innerHtmlComment, /<iframe/);
  assert.match(
    innerHtmlComment,
    /sanitizeAiHtml\([\s\S]*replaceFigmaEmbedsWithPlaceholders\(/,
    "placeholders must be built before the html reaches the DOM",
  );
});

test("public shares keep Figma comments on the read-only renderer", () => {
  const sharedCommentContainer = plain(
    "src/components/PageComponents/TaskDetail/SharedTask/CommentsAndDescription/Comments/CommentContainer.tsx",
  );
  const sharedCommentText = plain(
    "src/components/PageComponents/TaskDetail/SharedTask/CommentsAndDescription/Comments/CommentText.tsx",
  );

  assert.match(
    sharedCommentContainer,
    /import SharedCommentText from "\.\/CommentText";/,
  );
  assert.doesNotMatch(
    sharedCommentContainer,
    /CommentAndDescription\/CommentContainer\/CommentText/,
  );
  assert.match(sharedCommentText, /<InnerHTMLComment/);
  assert.doesNotMatch(sharedCommentText, /TipTapTaskDetail|<Tiptap/);
});

test("copying a comment reads the single read-only comment id", () => {
  const taskDetail = source("src/app/detail/[...slug]/TaskDetailComp.tsx");
  const commentActions = plain(
    "src/app/detail/[...slug]/useTaskDetailCommentActions.tsx",
  );

  assert.doesNotMatch(commentActions, /hasFigmaEmbed/);
  assert.match(
    commentActions,
    /getElementById\(\s*`comment-\$\{comment\.id\}-input`\s*\)/,
  );
  assert.doesNotMatch(
    taskDetail,
    /comment-\$\{commentIndex\}-input/,
    "no DOM id branch is left for Figma comments",
  );
});

test("the editor node view asks for the shared card and stops its events", () => {
  const figmaNode = plain("src/components/RTE/Extensions/FigmaTiptap/index.ts");
  const cardElement = plain(
    "src/components/RTE/Extensions/FigmaTiptap/figmaCardElement.ts",
  );

  assert.match(figmaNode, /createFigmaCardElement/);
  assert.match(figmaNode, /stopEvent/);
  assert.doesNotMatch(figmaNode, /liveEmbed/);
  assert.doesNotMatch(figmaNode, /renderFigmaPreview/);
  assert.doesNotMatch(figmaNode, /fetchFigmaOembed/);
  assert.match(cardElement, /dataset\.figmaEmbedPreview = "true"/);
  assert.match(cardElement, /IntersectionObserver/);
  assert.match(cardElement, /rootMargin: "200px"/);
  assert.match(cardElement, /setAttribute\("loading", "lazy"\)/);
  assert.match(cardElement, /setAttribute\("decoding", "async"\)/);
  assert.match(cardElement, /setAttribute\("fetchpriority", "low"\)/);
  assert.match(cardElement, /Connect Figma/);
  assert.match(cardElement, /Live preview/);
});

test("the preview endpoint caches and never asks for a live embed", () => {
  const route = plain("src/app/api/figma/oembed/route.ts");
  const figmaCard = plain("src/lib/figma/figmaCard.ts");

  assert.doesNotMatch(route, /liveEmbed/);
  assert.match(route, /figma:preview:v1:/);
  assert.match(route, /PREVIEW_CACHE_TTL_SECONDS = 900/);
  assert.match(route, /private, max-age=900, stale-while-revalidate=3600/);
  assert.match(route, /UPSTREAM_TIMEOUT_MS = 10_000/);
  assert.match(route, /MAX_FILE_BYTES = 2 \* 1024 \* 1024/);
  assert.match(route, /MAX_PREVIEW_IMAGES = 2/);
  assert.match(route, /"jpg"/);
  assert.match(route, /"0.5"/);
  assert.match(route, /"depth", "1"/);
  assert.match(route, /\/nodes/);
  assert.match(route, /COMPONENT_SET/);
  assert.doesNotMatch(route, /cache: "no-store"/);
  assert.doesNotMatch(figmaCard, /cache: "no-store"/);
  assert.match(figmaCard, /FIGMA_PREVIEW_CACHE_TTL_MS = 10 \* 60 \* 1000/);
  assert.doesNotMatch(figmaCard, /resolvedPreviews\.delete\(cacheKey\)/);
});

test("the persistent read view keeps its existing interactions", () => {
  const taskEditor = source("src/components/RTE/TipTapTaskDetail.tsx");
  const tiptapEditor = source("src/components/RTE/Components/TiptapEditor.tsx");
  const editorContainer = source(
    "src/components/RTE/Components/TiptapMainContainer.tsx",
  );
  const presentation = plain("src/components/RTE/taskDetailEditorPresentation.tsx");

  assert.match(
    taskEditor,
    /mode === "read-edit-description" \|\| mode === "read-edit-comments"/,
  );
  assert.match(taskEditor, /isEditModeActive=\{allowEdit\}/);
  assert.match(taskEditor, /if \(isReadOnlyContent\) return;/);
  assert.match(taskEditor, /onClickCapture=\{handleReadOnlyContentClick\}/);
  assert.match(presentation, /target\.closest\("\[data-figma-embed-preview\]"\)/);
  assert.match(editorContainer, /!isEditModeActive &&/);
  assert.match(editorContainer, /!isReadOnlyExistingContent && \(/);
  assert.match(taskEditor, /\.filter\(isContentCarouselImage\)/);
  assert.match(
    taskEditor,
    /\.\.\.\(carouselAttachments \?\? attachments \?\? \[\]\)/,
  );
  assert.match(editorContainer, /\{isEditModeActive && \(/);
  assert.match(tiptapEditor, /id=\{`\$\{id\}-input`\}/);
});
