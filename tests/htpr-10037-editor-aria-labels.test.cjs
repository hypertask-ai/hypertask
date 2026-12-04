const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { editorAttributesForMode, writingAssistanceEditorProps } = loadModule(
  "src/components/RTE/writingAssistance.ts",
  {
    "@tiptap/core": { Extension: { create: (config) => config } },
    "@tiptap/pm/state": { Plugin: class Plugin {}, PluginKey: class PluginKey {} },
    "@tiptap/pm/view": { Decoration: {}, DecorationSet: {} },
  },
);

const labeledModes = [
  ["snippet", "Snippet content"],
  ["create-comment", "Comment"],
  ["read-edit-comments", "Edit comment"],
  ["read-edit-description", "Description"],
];

for (const [mode, label] of labeledModes) {
  test(`the ${mode} editor is a labelled multiline textbox`, () => {
    const attributes = editorAttributesForMode(mode);
    assert.equal(attributes.role, "textbox");
    assert.equal(attributes["aria-multiline"], "true");
    assert.equal(attributes["aria-label"], label);
    assert.equal(attributes.spellcheck, "true");
  });
}

test("an explicit aria-label overrides the mode label", () => {
  const attributes = editorAttributesForMode("create-comment", "Reply to Ana");
  assert.equal(attributes.role, "textbox");
  assert.equal(attributes["aria-label"], "Reply to Ana");
});

test("an unknown mode keeps the base attributes and adds no label", () => {
  const attributes = editorAttributesForMode("something-else");
  assert.deepEqual(attributes, writingAssistanceEditorProps.attributes);
  assert.equal("aria-label" in attributes, false);
});
