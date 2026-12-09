const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const stubs = { "@/lib/constants/InteractiveOnboarding/constants": {}, "@/lib/constants/constants": {}, "@/lib/errors/userError": {} };
for (const [file, factory, first] of [
  ["tutorialSteps/workflowCompletionSteps.ts", "createWorkflowCompletionSteps", 27],
  ["tutorialSteps.ts", "createTutorialWorkflowSteps", 25],
]) {
  test(`${factory} preserves workflow completion behavior and scene order`, () => {
    const calls = [];
    let state = { scene27: {}, scene28: false, scene29: {}, scene30: {} };
    let board = { sections: [{ tasks: ["first", "second", "third"] }] };
    let activeTask = 0;
    const steps = loadModule(`src/hooks/General/${file}`, stubs)[factory]({
      activeColumn: 0, controller: { 74: { pressed: true }, 68: { pressed: true } },
      setSceneState: (update) => { state = update(state); }, setBoard: (update) => { board = update(board); },
      setActiveTask: (update) => { activeTask = update(activeTask); },
      descriptionEditor: { commands: { focus: (where) => calls.push(where) } },
      updateScene: (...args) => calls.push(args), errorShake: () => calls.push("shake"), exitTutorial: () => calls.push("exit"),
    });
    assert.deepEqual(Object.keys(steps), Array.from({ length: 34 - first }, (_, i) => `scene${i + first}`));
    assert.ok(Object.values(steps).every((step) => typeof step === "function"));
    for (const [scene, event] of [[27, { shiftKey: true }], [28, { key: "Enter" }], [29, { ctrlKey: true }], [30, { ctrlKey: true }], [31, {}], [32, { key: "x" }], [32, { key: "Escape" }], [33, { keyCode: 0 }], [33, { keyCode: 13 }]]) {
      steps[`scene${scene}`]({ preventDefault() {}, ...event });
    }
    assert.deepEqual(board.sections[0].tasks, ["second", "first", "third"]);
    assert.equal(activeTask, 1);
    assert.deepEqual(state, { scene27: { jPressed: true, shiftPressed: true }, scene28: true, scene29: { dPressed: true, ctrlPressed: true }, scene30: { jPressed: true, ctrlPressed: true } });
    assert.deepEqual(calls, [[undefined, false, undefined], ["taskDetail", true, undefined], "end", [undefined, false, undefined], [undefined, false, undefined], "shake", ["end", true, undefined], "exit"]);
  });
}
