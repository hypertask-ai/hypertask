import { useEffect, type DragEvent } from "react";
import type { Editor } from "@tiptap/react";
import { isNewTaskCtrlJ, requestNewTaskWrite, shapeNewTaskWriteResult, type NewTaskWriter } from "@/lib/ai/newTaskWrite";
import { applyChangedFormProperties, applyTaskWriterProperties } from "@/lib/createTaskWriterDraft";
import {
  GUEST_DEMO_TASK_PROMPT,
  GUEST_WRITER_SEEN_KEY,
  shouldShowGuestWriterIntro,
} from "@/lib/demo/guestBoardBuild";
import { isGuestCookieUser } from "@/lib/demo/isGuestClient";
import type { IForm, ITaskGlobalStates, TEditModeCTModal } from "@/models/CreateTaskModalModels/model";
import type { IAgent, ILabel, IProject, ISection, IUser } from "@/models/model";
import type { ICreateTaskModalAtom } from "@/store";
import { extractTaskProperties } from "@/utils/aiWriterUtils";

export const createTaskEditorId = "create-task-tiptap-description";

export const createTaskDivIds = {
  popoverContainer: "popover-wrapper-" + createTaskEditorId,
  wrapperId: "main-wrapper-create-task-" + createTaskEditorId,
  popoverId: "popoverId-" + createTaskEditorId,
  popoverTriggerButtonId: "popover-button-" + createTaskEditorId,
};

export function resolveOpeningAiPrompt(createTaskModal: ICreateTaskModalAtom) {
  const isPlainOpening =
    !createTaskModal.duplicate &&
    !createTaskModal.column_payload?.createTaskFromComment &&
    !createTaskModal.column_payload?.prefilledTitle &&
    !createTaskModal.column_payload?.prefilledDescription;
  return (
    createTaskModal.defaultEditFocus?.aiPrompt ??
    (isPlainOpening && shouldShowGuestWriterIntro() ? GUEST_DEMO_TASK_PROMPT : undefined)
  );
}

export function markGuestWriterSeen(): boolean {
  if (!isGuestCookieUser()) return false;
  try {
    window.localStorage.setItem(GUEST_WRITER_SEEN_KEY, "true");
    return true;
  } catch {
    return false;
  }
}

export function insertDroppedImages(editor: Editor | null, event: DragEvent) {
  event.preventDefault();
  event.stopPropagation();
  const { files } = event.dataTransfer;
  console.log(files);

  if (files && files.length > 0) {
    for (const file of Array.from(files)) {
      const [mime] = file.type.split("/");

      if (mime === "image") {
        const url = URL.createObjectURL(file);
        console.log("IMAGE URL  " + url);
        editor
          ?.chain()
          .focus()
          .setMedia({ "media-type": "img", src: url })
          .run();
      }
    }
  }
}

export function insertDictation(
  editor: Editor | null,
  text: string,
  setContent: boolean,
  handleChange: ITaskGlobalStates["handleChange"],
) {
  if (!editor) return;
  if (setContent) {
    editor.chain().setContent(text).focus("end").run();
    handleChange("description", editor.getHTML());
  } else editor.chain().focus().insertContent(text).run();
}

interface NewTaskWriterContext
  extends Pick<ITaskGlobalStates, "applyTaskWriterTitle" | "getCurrentTitle" | "handleChange"> {
  chips: NewTaskWriter["chips"];
  project: IProject | undefined;
  projectLabels: ILabel[] | undefined;
  projectSections: ISection[];
  projectAssignees: (IUser | IAgent)[];
  hasBoardChanged: () => boolean;
}

export function createNewTaskWriter({
  chips,
  project,
  projectLabels,
  projectSections,
  projectAssignees,
  hasBoardChanged,
  applyTaskWriterTitle,
  getCurrentTitle,
  handleChange,
}: NewTaskWriterContext): NewTaskWriter {
  return {
    chips,
    write: async (instruction, chip) => {
      if (!project) {
        throw new Error("Choose a board before writing a task.");
      }
      const html = await requestNewTaskWrite({ project, instruction, chip, currentTitle: getCurrentTitle() });
      if (hasBoardChanged()) {
        throw new Error("The board changed while writing. Please write again.");
      }
      const result = shapeNewTaskWriteResult(
        extractTaskProperties(html, projectLabels, projectSections, projectAssignees),
        chip,
        projectLabels,
      );
      if (!result.description.trim()) {
        throw new Error("The task writer returned nothing. Please try again.");
      }
      return {
        description: result.description,
        applyProperties: () => {
          if (result.title && !getCurrentTitle().trim()) {
            applyTaskWriterTitle(result.title);
          }
          applyTaskWriterProperties(result, handleChange);
        },
      };
    },
  };
}

interface MergedWriterResultHandlers
  extends Pick<ITaskGlobalStates, "applyTaskWriterTitle" | "handleChange"> {
  onAttachments: (attachments: IForm["attachments"]) => Promise<void>;
}

export function applyMergedWriterResult(
  editor: Editor | null,
  current: IForm,
  merged: IForm,
  { applyTaskWriterTitle, handleChange, onAttachments }: MergedWriterResultHandlers,
) {
  if (merged.title !== current.title) applyTaskWriterTitle(merged.title);
  if (merged.description !== current.description) {
    editor?.commands.setContent(merged.description);
    handleChange("description", merged.description);
  }
  applyChangedFormProperties(current, merged, handleChange);
  if (merged.attachments !== current.attachments) void onAttachments(merged.attachments);
}

export function useWriterOpened(isWriterOpen: boolean, enableAutoTitleGeneration: () => void) {
  useEffect(() => {
    if (!isWriterOpen) return;
    enableAutoTitleGeneration();
    markGuestWriterSeen();
  }, [enableAutoTitleGeneration, isWriterOpen]);
}

export function useEditorUpdateHandler(
  editor: Editor | null,
  onUpdate: () => void,
  scheduleTitleGeneration: ITaskGlobalStates["scheduleTitleGeneration"],
) {
  useEffect(() => {
    editor?.off("update");
    editor?.on("update", onUpdate);
  }, [editor, scheduleTitleGeneration]);
}

interface InlineWriteShortcut {
  enabled: boolean;
  isApple: boolean;
  blocked: boolean;
  isAiPanelActive: () => boolean;
  toggle: () => void;
}

export function useInlineWriteShortcut({ enabled, isApple, blocked, isAiPanelActive, toggle }: InlineWriteShortcut) {
  useEffect(() => {
    if (!enabled) return undefined;
    const toggleInlineWrite = (event: KeyboardEvent) => {
      if (!isNewTaskCtrlJ(event, isApple) || blocked || isAiPanelActive()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      toggle();
    };
    window.addEventListener("keydown", toggleInlineWrite, true);
    return () => window.removeEventListener("keydown", toggleInlineWrite, true);
  }, [enabled, isApple, blocked]);
}

interface DescriptionEditMode {
  editor: Editor | null;
  editMode: TEditModeCTModal;
  isWriterOpen: boolean;
  projectId: number | undefined;
  focusEditor: () => void;
  openWriter: () => void;
}

export function useDescriptionEditMode({ editor, editMode, isWriterOpen, projectId, focusEditor, openWriter }: DescriptionEditMode) {
  useEffect(() => {
    if (editMode === "Description" && !isWriterOpen) {
      focusEditor();
      if (projectId === 2) {
        console.log("🚀 ~ useEffect ~ hereiam");

        editor?.setEditable(true);
        editor?.view.dispatch(editor?.view.state.tr);
      }
    } else if (editMode === "Description-ai") {
      openWriter();
      editor?.chain().toggleHighlight({ color: "#b89bdd" });
    }
  }, [isWriterOpen, editMode, editor]);
}
