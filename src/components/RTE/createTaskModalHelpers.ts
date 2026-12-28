import type { Editor } from "@tiptap/react";
import { requestNewTaskWrite, shapeNewTaskWriteResult, type NewTaskWriter } from "@/lib/ai/newTaskWrite";
import { applyTaskWriterProperties } from "@/lib/createTaskWriterDraft";
import {
  GUEST_DEMO_TASK_PROMPT,
  GUEST_WRITER_SEEN_KEY,
  shouldShowGuestWriterIntro,
} from "@/lib/demo/guestBoardBuild";
import { isGuestCookieUser } from "@/lib/demo/isGuestClient";
import type { ITaskGlobalStates } from "@/models/CreateTaskModalModels/model";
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

export function insertDroppedImages(editor: Editor | null, { files }: DataTransfer) {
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
