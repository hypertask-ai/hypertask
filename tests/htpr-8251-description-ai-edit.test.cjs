const assert = require("node:assert/strict");
const test = require("node:test");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

function harness() {
  const actions = [];
  return {
    actions,
    mocks: {
      "@/hooks/useFlag": {
        useFlag: key => key === "htpr-8173-description-inline-drafts",
        useFlagLoaded: () => true,
      },
      "@/lib/flags/keys": { HTPR_7337_EDIT_WITH_AI_FLAG: "htpr-7337-edit-with-ai" },
      "@/hooks/MultiPages/AIChat/useCommentToAiChat": {
        useCommentToAiChat: () => ({ editTicketWithAi: id => actions.push(["chat", id]) }),
      },
      "@/lib/contexts/TaskDetail/TaskProvider": {
        useTaskContext: () => ({
          currentTask: { id: 123 }, comments: [{}],
          setEditMode: value => actions.push(["mode", value]),
        }),
      },
      "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
      "@/components/Common/Tooltip": { default: () => null },
      "./Tooltip": { default: () => null },
      "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
    },
  };
}

test("the description AI entry is the shared ai control and opens description editing", () => {
  const h = harness();
  const view = mount();
  try {
    const { default: Button } = loader(h.mocks)("src/components/PageComponents/TaskDetail/TopRow/CreateSummaryButton.tsx");
    view.render(React.createElement(Button));
    const ai = document.getElementById("description-ai-writer-button");
    assert.ok(ai, "the shared ai control renders");
    assert.equal(ai.textContent, "ai");
    assert.equal([...document.querySelectorAll("button")].find(node => /Edit with AI|AI Description/.test(node.textContent)), undefined, "the old Edit with AI button is gone");
    React.act(() => ai.click());
    assert.deepEqual(h.actions, [["mode", "description-ai"]]);
  } finally { view.close(); }
});

test("descriptions and comments resolve to the inline writer", () => {
  for (const mode of ["read-edit-description", "create-comment", "read-edit-comments"]) {
    const h = harness();
    const { useTaskDetailEditorWriter } = loader({
      ...h.mocks,
      "@/utils/api/Task Detail": { updateTask: async () => ({ status: 200 }) },
      "@/lib/ai/autoDescriptionSuggestion": {},
    })("src/components/RTE/useTaskDetailEditorWriter.tsx");
    const api = useTaskDetailEditorWriter(() => ({ mode, currentTask: { id: 123 } }));
    assert.equal(api.getDefaultMode(), "WriteWithAI", mode);
  }
});

