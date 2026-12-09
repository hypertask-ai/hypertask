const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const stubs = {
  "@/lib/constants/InteractiveOnboarding/constants": { getBoards: () => [null, { title: "Product Backlog" }] },
  "@/lib/constants/constants": {},
  "@/lib/errors/userError": {},
};
for (const [file, factory, last] of [
  ["tutorialSteps/navigationSteps.ts", "createNavigationSteps", 20],
  ["tutorialSteps.ts", "createTutorialNavigationSteps", 24],
]) {
  test(`${factory} returns working navigation scenes`, () => {
    const calls = [];
    let state = { scene16: false, scene17: false, scene18: false, scene20: false };
    const steps = loadModule(`src/hooks/General/${file}`, stubs)[factory]({
      activeModalIndex: 0, filteredOptions: [{ display: "tomorrow" }],
      remindMeModalInput: "", sideBarInput: "product backlog",
      setSceneState: (update) => { state = update(state); },
      setNotifications: (update) => assert.deepEqual(update([1, 2]), [1]),
      setActiveModalIndex: (value) => assert.equal(value, 0),
      updateScene: (...args) => calls.push(args),
      errorShake: () => calls.push("shake"),
    });
    assert.deepEqual(Object.keys(steps), Array.from({ length: last - 14 }, (_, i) => `scene${i + 15}`));
    assert.ok(Object.values(steps).every((step) => typeof step === "function"));
    steps.scene16({ keyCode: 72, preventDefault() {} });
    steps.scene17({ key: "Enter", preventDefault() {} });
    steps.scene18({ key: "Escape", preventDefault() {} });
    steps.scene16({ keyCode: 0, preventDefault() {} });
    assert.deepEqual(state, { scene16: true, scene17: true, scene18: true, scene20: false });
    assert.deepEqual(calls, [[undefined, false, undefined], ["inbox", true, undefined], ["landing", true, 3], "shake"]);
  });
}
