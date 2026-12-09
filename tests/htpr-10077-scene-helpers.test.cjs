const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRefactoredModuleRequire } = require("./refactored-module-require.cjs");
const load = createRefactoredModuleRequire(path.join(__dirname, "../src/hooks/General"), {
  react: { useMemo: (build) => build() },
  "@/lib/constants/InteractiveOnboarding/constants": { tutorialUsers: [{}, { name: "Alex" }] },
});
const { useScene } = load("./useScenes");
const { createContinuationScenes } = load("./sceneHelpers");
const continuationKeys = [0, 1, 4, 8, 28, 32];
const state = (active) => Object.fromEntries(Array.from({ length: 34 }, (_, index) => [
  `scene${index}`, continuationKeys.includes(index) ? active : {},
]));

test("continuation scenes preserve keys, copy, hints and completion state", () => {
  const sceneState = state(false);
  const { scenes } = useScene({ sceneState, isApple: false });
  const extracted = createContinuationScenes(sceneState);
  assert.deepEqual(extracted, Object.fromEntries([...continuationKeys, 33].map((key) => [key, scenes[key]])));
  assert.equal(Object.keys(scenes).length, 34);
  assert.equal(scenes[0].title, "Welcome to the Practice Board 👋");
  assert.equal(scenes[8].title, "Now let's assign user Alex to this task 🙋");
  assert.deepEqual(scenes[4].subtitle, [
    { type: "text", content: "Just hit" }, { type: "key", content: "Enter" },
  ]);
  for (const key of continuationKeys) {
    assert.deepEqual(scenes[key].hint.filter((hint) => hint.type === "key"), [
      { type: "key", content: key === 32 ? "ESC" : key < 2 ? "Enter" : "ENTER", active: false, index: 0 },
    ]);
  }
  const completed = useScene({ sceneState: state(true), isApple: true }).scenes;
  for (const key of continuationKeys) assert.equal(completed[key].hint.find((hint) => hint.type === "key").active, true);
  assert.deepEqual(completed[33], { title: "", subtitle: [], hint: [] });
  assert.equal(completed[6].hint[0].content, "CMD");
  assert.equal(scenes[6].hint[0].content, "CTRL");
  assert.equal(scenes[0].hint[1].active, false);
  assert.deepEqual(sceneState, state(false));
});
