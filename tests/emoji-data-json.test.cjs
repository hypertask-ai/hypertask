const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { allEmojis } = loadModule("src/lib/constants/emojiData.ts");

test("emoji JSON preserves categories and the exact entry count", () => {
  assert.deepStrictEqual(Object.keys(allEmojis), [
    "custom", "smileys_people", "animals_nature", "food_drink",
    "travel_places", "activities", "objects", "symbols", "flags",
  ]);
  assert.ok(Array.isArray(allEmojis.custom));
  assert.deepStrictEqual(allEmojis.custom, []);
  assert.equal(Object.values(allEmojis).reduce((sum, entries) => sum + entries.length, 0), 1898);
});

test("emoji finder resolves unified codes and skin-tone variations from JSON", () => {
  const { createEmojiFinder } = loadModule("src/utils/helperFunctions/TaskDetail/index.ts");
  const findEmoji = createEmojiFinder(allEmojis);
  assert.equal(findEmoji("1f600"), ":grinning:");
  assert.equal(findEmoji("1f44d"), ":+1:");
  assert.equal(findEmoji("1f1fa-1f1f8"), ":us:");
  assert.equal(findEmoji("1f44d-1f3fb"), ":+1:");
});

test("emoji wrapper needs no source-size exemption", async () => {
  const { STATIC_DATA } = await import("../scripts/check-file-size.mjs");
  assert.equal(STATIC_DATA.size, 0);
  const wrapper = fs.readFileSync(path.join(__dirname, "../src/lib/constants/emojiData.ts"), "utf8");
  assert.ok(wrapper.trimEnd().split("\n").length < 30);
});
