const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { editorAttributesForMode } = loadModule(
  "src/components/RTE/editorAccessibility.ts",
);

const baseAttributes = Object.freeze({
  spellcheck: "true",
  autocorrect: "on",
  autocapitalize: "sentences",
  writingsuggestions: "true",
});

const labeledModes = [
  ["snippet", "Snippet content"],
  ["create-comment", "Comment"],
  ["read-edit-comments", "Edit comment"],
  ["read-edit-description", "Description"],
];

for (const [mode, label] of labeledModes) {
  test(`the ${mode} editor is a labelled multiline textbox`, () => {
    const attributes = editorAttributesForMode(mode, undefined, baseAttributes);
    assert.equal(attributes.role, "textbox");
    assert.equal(attributes["aria-multiline"], "true");
    assert.equal(attributes["aria-label"], label);
    assert.equal(attributes.spellcheck, "true");
  });
}

test("base attributes survive the label", () => {
  const attributes = editorAttributesForMode("create-comment", undefined, baseAttributes);
  assert.deepEqual(
    Object.fromEntries(Object.keys(baseAttributes).map((key) => [key, attributes[key]])),
    baseAttributes,
  );
});

for (const [mode, label] of [
  ["create-comment", "Feedback"],
  ["read-edit-description", "Page content"],
]) {
  test(`a caller label overrides the ${mode} mode label`, () => {
    const attributes = editorAttributesForMode(mode, label, baseAttributes);
    assert.equal(attributes["aria-label"], label);
    assert.equal(attributes.role, "textbox");
    assert.equal(attributes["aria-multiline"], "true");
    assert.equal(attributes.spellcheck, "true");
  });
}

test("a caller label also labels a mode with no default label", () => {
  const attributes = editorAttributesForMode("something-else", "Reply to Ana", baseAttributes);
  assert.equal(attributes["aria-label"], "Reply to Ana");
});

test("an unknown mode keeps the base attributes and adds no label", () => {
  const attributes = editorAttributesForMode("something-else", undefined, baseAttributes);
  assert.deepEqual(attributes, baseAttributes);
  assert.equal("aria-label" in attributes, false);
  assert.equal("role" in attributes, false);
});

test("an empty caller label is treated as no label", () => {
  const attributes = editorAttributesForMode("snippet", "", baseAttributes);
  assert.deepEqual(attributes, baseAttributes);
});
