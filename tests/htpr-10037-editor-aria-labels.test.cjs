const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const chain = () => ({ configure: () => ({}), extend: () => chain(), create: () => ({}) });

const baseAttributes = Object.freeze({
  spellcheck: "true",
  autocorrect: "on",
  autocapitalize: "sentences",
  writingsuggestions: "true",
});

function editorOptionsFor(props) {
  let captured;
  const stubs = {
    react: {
      useRef: (initial) => ({ current: initial }),
      useEffect: () => {},
      useMemo: (factory) => factory(),
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
      useContext: () => false,
    },
    "@/lib/flags/definitions/htpr-5908-retype-lowercase": { HTPR_5908_RETYPE_LOWERCASE_FLAG: "htpr-5908-retype-lowercase" },
    "@/lib/flags/definitions/htpr-10181-figma-cards-open": { HTPR_10181_FIGMA_CARDS_OPEN_FLAG: "htpr-10181-figma-cards-open" },
    "@tiptap/extension-highlight": { __esModule: true, default: chain() },
    "@tiptap/extension-ordered-list": { __esModule: true, default: chain() },
    "@tiptap/extension-task-item": { __esModule: true, default: chain() },
    "@tiptap/extension-task-list": { __esModule: true, default: chain() },
    "@tiptap/extension-table": { TableKit: chain() },
    "@tiptap/react": {
      Extension: { create: (config) => config },
      nodePasteRule: () => ({}),
      useEditor: (received) => {
        captured = received;
        return null;
      },
    },
    "@tiptap/starter-kit": { __esModule: true, default: chain() },
    "@tiptap/extension-placeholder": { __esModule: true, default: chain() },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/contexts/mobileContext": { MobileViewContext: {} },
    "@/utils/helperFunctions/helperFunctions": { getRandomElement: () => "" },
    "@/lib/constants": { __esModule: true, default: { CommentTips: () => [], DescriptionTips: () => [] } },
    "@/styles/tiptap.module.scss": { __esModule: true, default: {} },
    "@tiptap/extension-underline": { __esModule: true, default: chain() },
    "@tiptap/extension-gapcursor": { __esModule: true, default: {} },
    "./draftSync": { normalizeEditorHtml: (html) => html, shouldSyncDraft: () => false },
    "./Extensions/SlashCommands/SlashCommands": { __esModule: true, default: () => ({}) },
    "./Extensions/Snippets/Snippets": { __esModule: true, default: {} },
    "@tiptap/extension-link": { __esModule: true, default: chain() },
    "./Extensions/LazyEmoji": { __esModule: true, default: chain() },
    "./suggestion": { __esModule: true, default: {} },
    "./MentionData": { createMentionData: () => ({}) },
    "./Extensions/FigmaTiptap": { Figma: chain() },
    "./Extensions/LoomTiptap": { Loom: {} },
    "./Extensions/resizableMedia": { ResizableMedia: chain() },
    "@/lib/storage/uploadViaApi": { uploadFilesViaApi: async () => [] },
    "./Extensions/YoutubeTiptap": { Youtube: {} },
    "./Extensions/HtmlBlock": { HtmlBlock: {} },
    "./Extensions/Hypertask-Links": { HypertaskPasteRule: {} },
    "@/lib/snippets": { focusTiptapEditor: () => {}, registerTiptapEditor: () => {}, unregisterTiptapEditor: () => {} },
    "./Extensions/ReplyBlockquote": { ReplyBlockquote: {} },
    "@/hooks/useFlag": { useFlag: () => false },
    "./Extensions/DeleteMentionOnBackspace": { withMentionBackspaceDeletion: () => [] },
    "./Extensions/LinkableMention": { LinkableMention: chain() },
    "./Extensions/SafeSplitBlock": { SafeSplitBlock: {} },
    "./writingAssistance": {
      writingAssistanceEditorProps: { attributes: baseAttributes },
      LocalWritingAssistance: chain(),
    },
  };
  const useTiptap = loadModule("src/components/RTE/Tiptap.ts", stubs).default;
  useTiptap({ trackFocus: false, ...props });
  return captured;
}

const labeledModes = [
  ["snippet", "Snippet content"],
  ["create-comment", "Comment"],
  ["read-edit-comments", "Edit comment"],
  ["read-edit-description", "Description"],
];

for (const [mode, label] of labeledModes) {
  test(`useTiptap labels the ${mode} editor as ${label}`, () => {
    const options = editorOptionsFor({ mode });
    const attributes = options.editorProps.attributes;
    assert.equal(attributes.role, "textbox");
    assert.equal(attributes["aria-multiline"], "true");
    assert.equal(attributes["aria-label"], label);
    assert.equal(attributes.spellcheck, "true");
  });
}

test("useTiptap preserves description scroll margins alongside its accessible label", () => {
  const options = editorOptionsFor({ mode: "read-edit-description" });
  assert.equal(options.editorProps.attributes["aria-label"], "Description");
  assert.ok(options.editorProps.scrollThreshold);
  assert.ok(options.editorProps.scrollMargin);
});

for (const [mode, ariaLabel] of [
  ["create-comment", "Feedback"],
  ["read-edit-description", "Page content"],
]) {
  test(`useTiptap preserves caller ariaLabel ${ariaLabel} for ${mode}`, () => {
    const options = editorOptionsFor({ mode, ariaLabel });
    assert.equal(options.editorProps.attributes["aria-label"], ariaLabel);
    assert.equal(options.editorProps.attributes.role, "textbox");
    assert.equal(options.editorProps.attributes["aria-multiline"], "true");
  });
}

test("useTiptap keeps base attributes without adding aria-label for unknown modes", () => {
  const options = editorOptionsFor({ mode: "something-else" });
  assert.deepEqual(options.editorProps.attributes, baseAttributes);
  assert.equal("aria-label" in options.editorProps.attributes, false);
});
