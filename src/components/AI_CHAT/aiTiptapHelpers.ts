import type { Editor } from "@tiptap/react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { ITeam } from "@/models/model";
import type { DockedChatScope } from "@/hooks/MultiPages/AIChat/useDockedChatScope";
import type { ICurrentInViewObject } from "@/store";
import { isDockedChatTicketScope } from "@/hooks/MultiPages/AIChat/dockedChatScope";
import { isEditableElement } from "@/utils/aiChat/focusRequestWindow";
import { sortBoardsByRecent } from "@/utils/aiChat/sortBoardsByRecent";

export const SCREENSHOT_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export type ControlledComposer = {
  showScope?: boolean;
  value: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  editorRef?: RefObject<Editor | null>;
  useTiptapEditor?: boolean;
  onChange: (value: string, cursor: number) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  placeholder: string;
  ariaLabel: string;
  isRecording: boolean;
  isProcessing: boolean;
  onRecordingChange: (recording: boolean) => void;
  onProcessingChange: (processing: boolean) => void;
  onDictation: (transcript: string) => void;
  dictationDisabled: boolean;
  projectId?: number | null;
  sendDisabled: boolean;
  queueMode: boolean;
  onSend: () => void;
};

export type AI_Tiptap_ContainerProps = {
  controlledComposer?: ControlledComposer;
  disabled?: boolean;
  active?: boolean;
  sidebarAgent?: string;
};

export type ChatScopeChipModel = {
  kind: "task" | "board" | "boards";
  label: string;
  title: string;
};

type BoardLabelSource = { title?: string | null; name?: string | null };

export function resolveMobileDictating({ isMobile, controlledComposer, isRecording, audioProcessing }: {
  isMobile: boolean;
  controlledComposer?: ControlledComposer;
  isRecording: boolean;
  audioProcessing: boolean;
}): boolean {
  return Boolean(
    isMobile &&
      (controlledComposer
        ? controlledComposer.isRecording || controlledComposer.isProcessing
        : isRecording || audioProcessing),
  );
}

export function resolveComposerText(
  controlledComposer: ControlledComposer | undefined,
  editorEmpty: boolean,
): boolean {
  return controlledComposer ? controlledComposer.value.trim().length > 0 : !editorEmpty;
}

export function resolveRecorderWrapperClassName({ phoneComposerMic, isRecording, mobileDictating, isMobile, hasComposerText }: {
  phoneComposerMic: boolean;
  isRecording: boolean;
  mobileDictating: boolean;
  isMobile: boolean;
  hasComposerText: boolean;
}): string | undefined {
  if (phoneComposerMic) return isRecording ? "min-w-0 flex-1" : "shrink-0";
  if (mobileDictating) return "order-2 min-w-0 flex-1";
  if (!isMobile) return undefined;
  return hasComposerText ? "order-3 ml-auto" : "order-4 ml-auto";
}

export function resolveComposerClassName({
  isMobile,
  chatCleanup,
}: {
  isMobile: boolean;
  chatCleanup: boolean;
}): string {
  if (!isMobile) return "!rounded-[4px] p-2";
  return `${chatCleanup ? "!rounded-[4px]" : "!rounded-[5px]"} px-3 pb-2 pt-3`;
}

export function isChatRecorderShortcut(
  event: KeyboardEvent,
  activeElement: HTMLElement | null,
): boolean {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return false;
  if (event.keyCode !== 68) return false;
  if (activeElement?.closest?.("#ai-chat-tiptap-editor")) return false;
  if (!activeElement) return true;
  return !(
    activeElement.tagName === "INPUT" ||
    activeElement.tagName === "TEXTAREA" ||
    activeElement.isContentEditable
  );
}

export function startComposerFocusRetry(root: HTMLElement | null): () => void {
  let tries = 0;
  const tick = () => {
    tries += 1;
    const composer = root?.querySelector<HTMLElement>(
      ".ProseMirror[contenteditable='true']"
    );
    const active = document.activeElement as HTMLElement | null;
    if (composer && active && (active === composer || composer.contains(active))) {
      window.clearInterval(interval);
      return;
    }
    if (isEditableElement(active)) {
      window.clearInterval(interval);
      return;
    }
    composer?.focus();
    if (tries >= 10) window.clearInterval(interval);
  };
  const interval = window.setInterval(tick, 60);
  return () => window.clearInterval(interval);
}

export function sortTeamsForScope(
  allTeams: ITeam[] | null | undefined,
  recentChatBoardIds: number[],
): ITeam[] {
  return sortBoardsByRecent(allTeams ?? [], recentChatBoardIds);
}

export function resolveScopeChip({
  teams,
  dockedScope,
  onTask,
  ticketScopeEnabled,
  inViewObject,
  currentProject,
}: {
  teams: ITeam[];
  dockedScope: DockedChatScope;
  onTask: boolean;
  ticketScopeEnabled: boolean;
  inViewObject: ICurrentInViewObject;
  currentProject: BoardLabelSource | null;
}): ChatScopeChipModel {
  const selectedProject = teams
    .flatMap((team) => team.projects)
    .find((project) => project.id === dockedScope);
  const currentBoardName =
    currentProject?.title ?? currentProject?.name ?? "Current board";
  const pickedBoardName =
    selectedProject?.title ?? selectedProject?.name ?? "Board";

  if (dockedScope === "all") {
    return { kind: "boards", label: "All boards", title: "All boards" };
  }
  if (typeof dockedScope === "number") {
    return { kind: "board", label: pickedBoardName, title: pickedBoardName };
  }
  if (
    isDockedChatTicketScope(dockedScope, onTask, ticketScopeEnabled) &&
    inViewObject.taskTicketNumber
  ) {
    return {
      kind: "task",
      label: inViewObject.taskTicketNumber,
      title: inViewObject.taskTitle ?? inViewObject.taskTicketNumber,
    };
  }
  return { kind: "board", label: currentBoardName, title: currentBoardName };
}
