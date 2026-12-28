import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { Editor } from "@tiptap/react";

import type { NewTaskWriteChip } from "@/lib/ai/newTaskWrite";
import { AI_SUGGEST_REPLY_EVENT } from "@/lib/constants/aiEvents";
import { tiptapForwardSlashRoute } from "@/lib/constants/APIRouteConstants";
import { cycleFocusWithin, insertSanitizedEditableTransfer } from "@/lib/inlineDraftAiDom";
import { sanitizeAiHtml } from "@/utils/helperFunctions/sanitizeHtml";
import {
  inlineDraftAiCommandForInstruction,
  isSuggestReplyShortcut,
  type InlineDraftAiRequestDescriptor,
  type InlineDraftAiReviewState,
  type InlineDraftAiSourceSnapshot,
} from "./inlineDraftAi";

export const MOBILE_EDIT_ACTIONS = [
  ["Improve readability", "ImproveReadability", undefined],
  ["Fix spelling", "FixSpellingAndGrammar", undefined],
  ["Simplify", "Simplify", undefined],
  ["Unslop", "Unslop", undefined],
  ["Structured", "Structured", undefined],
  ["Shorter", "MakeShorter", undefined],
  ["Friendlier", "CustomEdit", "Make the tone friendlier."],
] as const;

export interface LastAction {
  command: string;
  instruction?: string;
  label?: string;
  sourceContent?: string;
  sourceKind?: "source" | "proposal";
  sourceRevision?: number;
  taskWrite?: { chip: NewTaskWriteChip | null };
}

export interface MobileOpeningSource {
  snapshot: InlineDraftAiSourceSnapshot;
}

interface CurrentRef<T> {
  readonly current: T;
}

interface InlineDraftAiKeyDownContext {
  editor: Editor;
  isApple: boolean;
  rootRef: CurrentRef<HTMLElement | null>;
  boxShortcutsRef: CurrentRef<boolean>;
  loadingRef: CurrentRef<boolean>;
  recordingRef: CurrentRef<boolean>;
  audioProcessingRef: CurrentRef<boolean>;
  allowSuggestReplyRef: CurrentRef<boolean>;
  promptRef: CurrentRef<string>;
  closeRef: CurrentRef<() => void>;
}

export function handleInlineDraftAiKeyDown(
  event: KeyboardEvent,
  {
    editor, isApple, rootRef, boxShortcutsRef, loadingRef, recordingRef,
    audioProcessingRef, allowSuggestReplyRef, promptRef, closeRef,
  }: InlineDraftAiKeyDownContext,
) {
  const modKey = isApple ? event.metaKey : event.ctrlKey;
  const dictating = recordingRef.current || audioProcessingRef.current;
  if (boxShortcutsRef.current && modKey) {
    if (event.key === "Enter" && (loadingRef.current || dictating)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const insideBox = rootRef.current?.contains(event.target as Node);
    if (event.code === "KeyJ" && !event.shiftKey && !event.altKey && !dictating && insideBox) {
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
      editor.commands.focus();
      return;
    }
  }

  if (event.key === "Escape") {
    if (recordingRef.current || audioProcessingRef.current) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    closeRef.current();
    return;
  }

  if (allowSuggestReplyRef.current && isSuggestReplyShortcut(event)) {
    event.preventDefault();
    event.stopPropagation();
    if (
      !loadingRef.current &&
      !recordingRef.current &&
      !audioProcessingRef.current &&
      !promptRef.current.trim() &&
      editor.isEmpty
    ) {
      window.dispatchEvent(new CustomEvent(AI_SUGGEST_REPLY_EVENT));
    }
    return;
  }

  if (event.key !== "Tab") return;
  const root = rootRef.current;
  if (!root) return;

  cycleFocusWithin(root, event);
}

export function describeInlineDraftAiRequest(
  action: LastAction,
  { refiningProposal, drafts, revisions, readSelection }: {
    refiningProposal: boolean;
    drafts: { source: string; proposal: string } | null;
    revisions: { source: number; proposal: number };
    readSelection: () => string;
  },
): InlineDraftAiRequestDescriptor {
  const draftKind = refiningProposal ? "proposal" : "source";
  const sourceKind = action.sourceKind ?? draftKind;
  return {
    command: action.command,
    instruction: action.instruction,
    label: action.label ?? "AI edit",
    sourceContent: action.sourceContent ?? (drafts ? drafts[draftKind] : readSelection()),
    sourceKind,
    sourceRevision: action.sourceRevision ?? revisions[sourceKind],
  };
}

export async function requestInlineDraftAiHtml(
  request: {
    content: string;
    command: string;
    instruction?: string;
    projectId?: number | null;
    taskId?: number | null;
  },
  sanitize: boolean,
): Promise<string> {
  const response = await fetch(tiptapForwardSlashRoute, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(
      new Error(
        typeof data?.error === "string"
          ? data.error
          : "Unable to rewrite this draft. Please try again.",
      ),
      { status: response.status, response: { status: response.status, data } },
    );
  }
  if (typeof data?.corrected_html !== "string" || !data.corrected_html) {
    throw new Error("AI returned no draft. Please try again.");
  }
  if (!sanitize) return data.corrected_html as string;
  const sanitizedHtml = sanitizeAiHtml(data.corrected_html as string);
  if (!sanitizedHtml) {
    throw new Error("AI returned no usable draft. Please try again.");
  }
  return sanitizedHtml;
}

export function inlineDraftAiRetryAction(lastAction: LastAction, hasSelection: boolean): LastAction {
  const { instruction, taskWrite } = lastAction;
  if (taskWrite || !instruction) return lastAction;
  return { command: inlineDraftAiCommandForInstruction(hasSelection), instruction };
}

export function hasPendingNewerMobileInput(
  pendingInputHtml: string | null,
  renderedInputHtml: string,
) {
  return pendingInputHtml !== null && pendingInputHtml !== renderedInputHtml;
}

export function mobileEditableHandlers(mobileInternalDragRef: { current: boolean }) {
  return {
    handleMobileEditableKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => event.stopPropagation(),
    handleMobileEditableDragStart: () => { mobileInternalDragRef.current = true; },
    handleMobileEditableDragEnd: () => { mobileInternalDragRef.current = false; },
    handleMobileEditableDrop: (event: ReactDragEvent<HTMLDivElement>) => {
      if (mobileInternalDragRef.current) {
        mobileInternalDragRef.current = false;
        return;
      }
      insertSanitizedEditableTransfer(event);
    },
  };
}

export function useSyncedRef<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}

export function useInlineDraftAiSheet({
  isMobileAiSheet, mobileReview, sheetViewport, mobilePromptInputRef, closeRef,
}: {
  isMobileAiSheet: boolean;
  mobileReview: InlineDraftAiReviewState;
  sheetViewport: { bottomInset: number; visibleHeight: number } | null;
  mobilePromptInputRef: CurrentRef<HTMLTextAreaElement | null>;
  closeRef: CurrentRef<() => void>;
}) {
  const focusPromptInSheet = useCallback(() => {
    if (!isMobileAiSheet || mobileReview.phase !== "input") return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const input = mobilePromptInputRef.current;
        input?.focus({ preventScroll: true });
        input?.setSelectionRange(input.value.length, input.value.length);
      });
    });
  }, [isMobileAiSheet, mobileReview.phase]);

  useEffect(() => {
    if (mobileReview.isRefining) focusPromptInSheet();
  }, [focusPromptInSheet, mobileReview.isRefining]);

  useEffect(() => {
    const input = mobilePromptInputRef.current;
    if (!isMobileAiSheet || !input || document.activeElement !== input) return;
    input.scrollIntoView({ block: "nearest" });
  }, [isMobileAiSheet, sheetViewport?.bottomInset, sheetViewport?.visibleHeight]);

  useEffect(() => {
    if (!isMobileAiSheet) return;
    const previous = window.__htHandleBack;
    window.__htHandleBack = () => {
      closeRef.current();
      return true;
    };
    return () => {
      window.__htHandleBack = previous;
    };
  }, [isMobileAiSheet]);

  return focusPromptInSheet;
}

export function useInlineDraftAiFocusAndDismiss({
  presentation, isLoading, isMobileAiSheet, promptInputRef, ...context
}: InlineDraftAiKeyDownContext & {
  presentation: string;
  isLoading: boolean;
  isMobileAiSheet: boolean;
  promptInputRef: CurrentRef<HTMLElement | null>;
}) {
  const { editor, isApple, rootRef, loadingRef, recordingRef, audioProcessingRef, closeRef } = context;

  useEffect(() => {
    if (presentation !== "inline") return;
    const active = document.activeElement;
    const focusIsOurs =
      !active ||
      active === document.body ||
      Boolean(rootRef.current?.contains(active)) ||
      editor.view.dom.contains(active);
    if (!focusIsOurs) return;
    const target = isLoading ? rootRef.current : promptInputRef.current;
    target?.focus({ preventScroll: true });
  }, [editor, presentation, isLoading]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleInlineDraftAiKeyDown(event, context);
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [editor, isApple]);

  useEffect(() => {
    if (isMobileAiSheet) return;
    const onPointerDown = (event: PointerEvent) => {
      if (loadingRef.current || recordingRef.current || audioProcessingRef.current) return;
      const root = rootRef.current;
      const target = event.target as Node;
      if (!root || root.contains(target) || editor.view.dom.contains(target)) return;
      closeRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [editor, isMobileAiSheet]);
}

export function useMobileEditableSurface({
  isMobileAiSheet, mobileReview, mobileEditableHtml, mobileEditableSurfaceHtml,
  mobileEditableSurfaceRef, mobileEditableInputHtmlRef,
}: {
  isMobileAiSheet: boolean;
  mobileReview: InlineDraftAiReviewState;
  mobileEditableHtml: string;
  mobileEditableSurfaceHtml: string;
  mobileEditableSurfaceRef: CurrentRef<HTMLElement | null>;
  mobileEditableInputHtmlRef: { current: string | null };
}) {
  useLayoutEffect(() => {
    const surface = mobileEditableSurfaceRef.current;
    if (!isMobileAiSheet || !surface) return;
    const pendingInputHtml = mobileEditableInputHtmlRef.current;
    if (hasPendingNewerMobileInput(pendingInputHtml, mobileEditableHtml)) return;
    mobileEditableInputHtmlRef.current = null;
    if (pendingInputHtml === mobileEditableHtml || surface.innerHTML === mobileEditableSurfaceHtml) return;
    surface.innerHTML = mobileEditableSurfaceHtml;
  }, [
    isMobileAiSheet, mobileEditableHtml, mobileEditableSurfaceHtml,
    mobileReview.isRefining, mobileReview.phase, mobileReview.showOriginal,
  ]);
}
