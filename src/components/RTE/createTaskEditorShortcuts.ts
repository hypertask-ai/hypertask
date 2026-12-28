import type { Editor } from "@tiptap/react";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import type { ITaskGlobalStates } from "@/models/CreateTaskModalModels/model";

const attachmentButtonId = "create-task-modal-attachmentUpload";

interface CreateTaskEditorShortcutContext
  extends Pick<
    ITaskGlobalStates,
    | "editMode"
    | "userInput"
    | "setEditMode"
    | "setCurrentFocusedElement"
    | "setShowConfirmationModal"
  > {
  editor: Editor;
  newTaskWindow: boolean;
  editorContainerId: string;
  endTour: () => void;
  toggleAiTaskWriterVisibility: () => void;
}

export function runCreateTaskEditorShortcut(
  e: KeyboardEvent,
  cmdControl: boolean,
  {
    editor,
    editMode,
    userInput,
    newTaskWindow,
    editorContainerId,
    setEditMode,
    setCurrentFocusedElement,
    setShowConfirmationModal,
    endTour,
    toggleAiTaskWriterVisibility,
  }: CreateTaskEditorShortcutContext,
) {
  if (e.key === "Escape") {
    if (editMode === "Description-ai" && userInput.length > 0) {
      setShowConfirmationModal(false);
    } else {
      setEditMode(null);
      editor.commands.blur();
      return;
    }
  }
  if (cmdControl && e.keyCode === KeyCodes.J) {
    if (newTaskWindow) return;
    e.preventDefault();
    console.log("🚀 ~ handleKeyDown ~ endTour");
    endTour();
    document
      .getElementById(editorContainerId)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
    editor.chain().focus().toggleHighlight({ color: "#b89bdd" });
    toggleAiTaskWriterVisibility();
  }
  if (e.shiftKey && cmdControl && e.keyCode === KeyCodes.ONE) {
    e.preventDefault();
    editor.chain().focus().toggleHeading({ level: 1 }).run();
  }
  if (e.shiftKey && cmdControl && e.keyCode === KeyCodes.TWO) {
    e.preventDefault();
    editor.chain().focus().toggleHeading({ level: 2 }).run();
  }
  if (e.keyCode === KeyCodes.C && e.shiftKey && cmdControl) {
    e.preventDefault();
    const selectAllIfNeeded = () => {
      const { from, to } = editor.state.selection ?? { from: 0, to: 0 };
      if (from === to) editor.chain().focus().selectAll().run();
      return editor.state.selection ?? { from: 0, to: 0 };
    };

    if (e.altKey) {
      const { from, to } = selectAllIfNeeded();
      const text = editor.state.doc.textBetween(from, to, "\n");
      editor.chain().focus().deleteSelection().insertContent({
        type: "codeBlock",
        content: text ? [{ type: "text", text }] : undefined,
        attrs: { language: "javascript" },
      }).run();
    } else {
      const { from, to } = editor.state.selection ?? { from: 0, to: 0 };
      editor.chain()
        .focus()
        .command(({ commands }) => (from === to ? commands.selectAll() : true))
        .setCode()
        .run();
    }
  }
  if (e.shiftKey && cmdControl && e.keyCode === KeyCodes.A) {
    e.preventDefault();
    document.getElementById(attachmentButtonId)?.click();
    setEditMode("Description");
    setCurrentFocusedElement("Description");
  }

  if (e.shiftKey && cmdControl && e.keyCode === KeyCodes.D) {
    e.preventDefault();
    document.getElementById("create-task-modal-audio-button")?.click();
  }

  if (e.shiftKey && cmdControl && e.keyCode === KeyCodes.F) {
    e.preventDefault();
    document.getElementById("create-task-modal-audio-button-improve")?.click();
  }

  if (e.altKey && e.keyCode === KeyCodes.V) {
    e.preventDefault();
    document.getElementById("create-task-modal-audio-button")?.click();
  }

  if (e.keyCode === KeyCodes.F2) {
    e.preventDefault();
    setEditMode("title");
    setCurrentFocusedElement("Title");
  }
}
