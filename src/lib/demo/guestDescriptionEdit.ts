import type { TaskId } from "@/lib/ids";

interface GuestDescriptionClick {
  isGuest: boolean;
  isMobile: boolean;
  clickCount: number;
  isEditorSurface: boolean;
  isInteractiveTarget: boolean;
}

export const GUEST_DESCRIPTION_INTERACTIVE_TARGET =
  "a, button, img, video, audio, iframe, input, textarea, [data-node-view-wrapper], [contenteditable='true']";

export const GUEST_DESCRIPTION_EDIT_REQUEST_EVENT =
  "hypertask:guest-description-edit-request";
export const GUEST_DESCRIPTION_EDITOR_ID = "description";

export interface GuestDescriptionEditRequestDetail {
  taskId: TaskId | number;
  editorId: string;
}

interface GuestDescriptionEditor {
  isFocused: boolean;
  setEditable: (editable: boolean, emitUpdate?: boolean) => void;
  commands: { focus: (position?: "end") => boolean };
}

type GuestDescriptionEventWindow = Window & typeof globalThis;

export function shouldEnterGuestDescriptionEdit({
  isGuest,
  isMobile,
  clickCount,
  isEditorSurface,
  isInteractiveTarget,
}: GuestDescriptionClick): boolean {
  return (
    isGuest &&
    !isMobile &&
    clickCount === 1 &&
    isEditorSurface &&
    !isInteractiveTarget
  );
}

export function dispatchGuestDescriptionEditRequest(
  root: GuestDescriptionEventWindow,
  detail: GuestDescriptionEditRequestDetail
): void {
  root.dispatchEvent(
    new root.CustomEvent<GuestDescriptionEditRequestDetail>(
      GUEST_DESCRIPTION_EDIT_REQUEST_EVENT,
      { detail }
    )
  );
}

export function subscribeGuestDescriptionEditRequests({
  root,
  taskId,
  editorId,
  onRequest,
  onClear,
}: {
  root: GuestDescriptionEventWindow;
  taskId: TaskId | number;
  editorId: string;
  onRequest: (taskId: TaskId | number) => void;
  onClear: () => void;
}): () => void {
  const handleRequest = (event: Event) => {
    const detail = (event as CustomEvent<GuestDescriptionEditRequestDetail>)
      .detail;
    if (detail?.taskId !== taskId || detail.editorId !== editorId) return;
    onRequest(taskId);
  };

  root.addEventListener(GUEST_DESCRIPTION_EDIT_REQUEST_EVENT, handleRequest);
  return () => {
    root.removeEventListener(
      GUEST_DESCRIPTION_EDIT_REQUEST_EVENT,
      handleRequest
    );
    onClear();
  };
}

export function syncGuestDescriptionEditorState({
  editor,
  editable,
  isGuest,
  isMobile,
  mode,
  taskId,
  pendingTaskId,
  clearPending,
}: {
  editor: GuestDescriptionEditor;
  editable: boolean;
  isGuest: boolean;
  isMobile: boolean;
  mode: string;
  taskId: TaskId | number;
  pendingTaskId: TaskId | number | null;
  clearPending: () => void;
}): boolean {
  editor.setEditable(editable, false);

  const shouldFocus =
    editable &&
    isGuest &&
    !isMobile &&
    mode === "read-edit-description" &&
    pendingTaskId === taskId;

  if (!shouldFocus) return false;
  clearPending();
  if (editor.isFocused) return true;
  return editor.commands.focus("end");
}
