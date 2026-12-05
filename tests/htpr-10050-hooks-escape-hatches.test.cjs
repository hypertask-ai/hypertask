const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

for (const htmlSection of [true, false]) {
  test(`initial task focus handles ${htmlSection ? "HTML" : "non-HTML"} sections`, () => {
    let focusCalls = 0;
    const updates = [];
    class HTMLElement {
      focus() { focusCalls++; }
    }
    const section = htmlSection ? new HTMLElement() : {};
    const { default: useHandleFocus } = loadModule("src/hooks/Homepage/useHandleFocus.ts", {
      "@/store": { activeSectionAtom: "section", currentProjectAtom: "project", activeItemAtom: "item" },
      "@/lib/state": {
        useSetRecoilState: () => () => {},
        useRecoilState: () => [{ id: 42 }, () => {}],
      },
      jotai: { useStore: () => ({ get: () => 1 }) },
      "../MultiPages/useUpdateTaskInBoards": {
        default: () => ({ updateActiveItemAndItemInView: (...args) => updates.push(args) }),
      },
      "@/utils/helperFunctions/helperFunctions": {},
    }, {
      globals: { HTMLElement, document: { getElementById: () => ({ children: [{}, section] }) } },
    });
    const hook = useHandleFocus([{ items: [] }, { items: [{ id: 7 }] }, { items: [{ id: 8 }] }]);
    hook.moveFocusWhenNoActive();
    assert.equal(focusCalls, htmlSection ? 1 : 0);
    assert.deepEqual(updates, [[7, 42, 1]]);
  });
}
