import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type Dispatch,
  type FormEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type SetStateAction,
} from "react";
import type { Editor } from "@tiptap/react";
import toast from "react-hot-toast";

import type { NewTaskWriteChip, NewTaskWriter } from "@/lib/ai/newTaskWrite";
import { AI_SUGGEST_REPLY_EVENT } from "@/lib/constants/aiEvents";
import { tiptapForwardSlashRoute } from "@/lib/constants/APIRouteConstants";
import { notifyError } from "@/lib/errors/userError";
import {
  cycleFocusWithin,
  insertSanitizedEditableTransfer,
  sanitizedEditableHtml,
  selectedHtml,
  stripEditablePlaceholderMetadata,
} from "@/lib/inlineDraftAiDom";
import { sanitizeAiHtml } from "@/utils/helperFunctions/sanitizeHtml";
import {
  applyInlineDraftAiProposalIfFresh,
  canRetryInlineDraftAiRequest,
  createInlineDraftAiSourceSnapshot,
  initialInlineDraftAiReviewState,
  inlineDraftAiCommandForInstruction,
  inlineDraftAiLoadingMessage,
  inlineDraftAiMobileRequestLabel,
  inlineDraftAiReviewReducer,
  isSuggestReplyShortcut,
  nextInlineDraftAiScope,
  resolveInitialInlineDraftAiRange,
  type InlineDraftAiRange,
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
  const data = await response.json().catch(() => { console.warn("[inlineDraftAi] Response was not valid JSON", { status: response.status }); return null; });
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

export function useMobileDraftState() {
  const [mobileOpeningSource, setMobileOpeningSource] = useState<MobileOpeningSource | null>(null);
  const [mobileSourceDraft, setMobileSourceDraft] = useState("");
  const [hasMobileDraft, setHasMobileDraft] = useState(false);
  const [hasMobileGeneratedDraft, setHasMobileGeneratedDraft] = useState(false);
  const [mobileReview, dispatchMobileReview] = useReducer(inlineDraftAiReviewReducer, initialInlineDraftAiReviewState);
  const mobileEditableInputHtmlRef = useRef<string | null>(null);
  const mobileSourceDraftRef = useRef("");
  const mobileProposalDraftRef = useRef("");
  const mobileSourceRevisionRef = useRef(0);
  const mobileProposalRevisionRef = useRef(0);
  return {
    mobileOpeningSource, setMobileOpeningSource, mobileSourceDraft, setMobileSourceDraft, hasMobileDraft, setHasMobileDraft,
    hasMobileGeneratedDraft, setHasMobileGeneratedDraft, mobileReview, dispatchMobileReview, mobileEditableInputHtmlRef,
    mobileSourceDraftRef, mobileProposalDraftRef, mobileSourceRevisionRef, mobileProposalRevisionRef,
  };
}

type MobileDraftState = ReturnType<typeof useMobileDraftState>;

export function useInlineDraftAiOpening({
  editor, isMobileAiSheet, suppressEditorSelectionHighlight, mobileDraft, setScope,
  loadingRef, requestIdRef, toastIdRef, wasEditableRef,
}: {
  editor: Editor;
  isMobileAiSheet: boolean;
  suppressEditorSelectionHighlight: boolean;
  mobileDraft: MobileDraftState;
  setScope: Dispatch<SetStateAction<InlineDraftAiRange | null>>;
  loadingRef: CurrentRef<boolean>;
  requestIdRef: { current: number };
  toastIdRef: CurrentRef<string | null>;
  wasEditableRef: CurrentRef<boolean>;
}) {
  useEffect(() => {
    if (!editor) return;
    const current = editor.state.selection;
    const initial = resolveInitialInlineDraftAiRange({
      from: current.from, to: current.to, docSize: editor.state.doc.content.size, isEmpty: editor.isEmpty,
    });
    if (!suppressEditorSelectionHighlight && (initial.from !== current.from || initial.to !== current.to)) {
      editor.commands.setTextSelection(initial);
    }
    setScope(initial);
    const openingHtml = isMobileAiSheet ? selectedHtml(editor, initial) : "";
    mobileDraft.setMobileOpeningSource(
      isMobileAiSheet ? { snapshot: createInlineDraftAiSourceSnapshot(editor.state.doc, initial) } : null,
    );
    mobileDraft.setMobileSourceDraft(openingHtml);
    mobileDraft.setHasMobileDraft(Boolean(openingHtml));
    mobileDraft.mobileSourceDraftRef.current = openingHtml;
    mobileDraft.mobileProposalDraftRef.current = "";
    if (isMobileAiSheet) {
      mobileDraft.dispatchMobileReview({ type: "reset" });
      mobileDraft.setHasMobileGeneratedDraft(false);
      mobileDraft.mobileSourceRevisionRef.current = 0;
      mobileDraft.mobileProposalRevisionRef.current = 0;
    }

    const syncScope = () => {
      if (loadingRef.current) return;
      const { from, to } = editor.state.selection;
      setScope((previous) => (previous ? nextInlineDraftAiScope(previous, { from, to }) : { from, to }));
    };
    editor.on("selectionUpdate", syncScope);

    return () => {
      requestIdRef.current += 1;
      if (toastIdRef.current) toast.dismiss(toastIdRef.current);
      editor.off("selectionUpdate", syncScope);
      if (!editor.isEditable && wasEditableRef.current) editor.setEditable(true);
    };
  }, [editor, isMobileAiSheet, suppressEditorSelectionHighlight]);
}

export function inlineDraftAiPromptAction(
  instruction: string,
  { mobileDraft, writeMode, chip, hasSelection }: {
    mobileDraft: MobileDraftState | null;
    writeMode: boolean;
    chip: NewTaskWriteChip | null;
    hasSelection: boolean;
  },
): LastAction {
  if (mobileDraft) {
    const { isRefining } = mobileDraft.mobileReview;
    const sourceContent = (isRefining ? mobileDraft.mobileProposalDraftRef : mobileDraft.mobileSourceDraftRef).current;
    return {
      command: inlineDraftAiCommandForInstruction(Boolean(sourceContent)),
      instruction,
      label: inlineDraftAiMobileRequestLabel(isRefining, mobileDraft.hasMobileDraft),
      sourceContent,
    };
  }
  if (writeMode) return { command: "WriteContent", instruction, taskWrite: { chip } };
  return { command: inlineDraftAiCommandForInstruction(hasSelection), instruction };
}

export function mobileDraftInputHandlers(
  mobileDraft: MobileDraftState, emptyHtml: string, applySource: (html: string) => void,
) {
  const readEditableHtml = (event: FormEvent<HTMLDivElement>) => {
    const html = sanitizedEditableHtml(event);
    stripEditablePlaceholderMetadata(event.currentTarget);
    if (!html) event.currentTarget.innerHTML = emptyHtml;
    return html;
  };
  return {
    handleMobileSourceInput: (event: FormEvent<HTMLDivElement>) => {
      const sourceDraft = readEditableHtml(event);
      mobileDraft.mobileEditableInputHtmlRef.current = sourceDraft;
      mobileDraft.mobileSourceDraftRef.current = sourceDraft;
      mobileDraft.setMobileSourceDraft(sourceDraft);
      mobileDraft.mobileSourceRevisionRef.current += 1;
      applySource(sourceDraft);
    },
    handleMobileProposalInput: (event: FormEvent<HTMLDivElement>) => {
      const proposal = readEditableHtml(event);
      mobileDraft.mobileEditableInputHtmlRef.current = proposal;
      mobileDraft.mobileProposalDraftRef.current = proposal;
      mobileDraft.mobileProposalRevisionRef.current += 1;
      mobileDraft.dispatchMobileReview({ type: "edit-proposal", proposal });
    },
    handleMobileEditableBlur: (event: ReactFocusEvent<HTMLDivElement>) => { readEditableHtml(event); },
  };
}

export function mobilePromptCopy(isRefining: boolean, hasMobileDraft: boolean) {
  if (isRefining) {
    return { mobilePromptPlaceholder: "Tell AI how to refine this proposal…", mobileInputLabel: "AI proposal" };
  }
  return hasMobileDraft
    ? { mobilePromptPlaceholder: "Describe how to edit the text", mobileInputLabel: "Your draft · tap to edit" }
    : { mobilePromptPlaceholder: "Describe the text you want written…", mobileInputLabel: "Comment" };
}

export function mobileDraftRevisions(mobileDraft: MobileDraftState) {
  return {
    source: mobileDraft.mobileSourceRevisionRef.current,
    proposal: mobileDraft.mobileProposalRevisionRef.current,
  };
}

export function inlineDraftAiRunner({
  editor, scope, prompt, isMobileAiSheet, mobileDraft, newTaskWriter, projectId, taskId, replaceScope,
  loadingRef, requestIdRef, toastIdRef, wasEditableRef,
  setPrompt, setIsLoading, setHasResult, setLastAction, setSelectedWriteChipKey,
}: {
  editor: Editor;
  scope: InlineDraftAiRange;
  prompt: string;
  isMobileAiSheet: boolean;
  mobileDraft: MobileDraftState;
  newTaskWriter?: NewTaskWriter;
  projectId?: number | null;
  taskId?: number | null;
  replaceScope: (html: string, range: InlineDraftAiRange) => void;
  loadingRef: { current: boolean };
  requestIdRef: { current: number };
  toastIdRef: { current: string | null };
  wasEditableRef: { current: boolean };
  setPrompt: Dispatch<SetStateAction<string>>;
  setIsLoading: (isLoading: boolean) => void;
  setHasResult: (hasResult: boolean) => void;
  setLastAction: (action: LastAction) => void;
  setSelectedWriteChipKey: (key: string | null) => void;
}) {
  const {
    setMobileSourceDraft, setHasMobileDraft, setHasMobileGeneratedDraft, mobileReview, dispatchMobileReview,
    mobileSourceDraftRef, mobileProposalDraftRef, mobileSourceRevisionRef,
  } = mobileDraft;
  const mobileRevisions = () => mobileDraftRevisions(mobileDraft);

  return async (action: LastAction) => {
    if (loadingRef.current) return;

    const range = { ...scope };
    const selectionPresent = range.to > range.from;
    const refiningProposal = isMobileAiSheet && mobileReview.isRefining;
    const descriptor = describeInlineDraftAiRequest(action, {
      refiningProposal,
      drafts: isMobileAiSheet
        ? { source: mobileSourceDraftRef.current, proposal: mobileProposalDraftRef.current }
        : null,
      revisions: mobileRevisions(),
      readSelection: () => (selectionPresent ? selectedHtml(editor, range) : ""),
    });
    const content = descriptor.sourceContent;
    const mobileSourceSnapshot = isMobileAiSheet
      ? createInlineDraftAiSourceSnapshot(editor.state.doc, range)
      : null;
    if (!content && action.command !== "WriteContent") return;
    if (
      !isMobileAiSheet &&
      !selectionPresent &&
      !editor.isEmpty &&
      !action.taskWrite &&
      action.command === "WriteContent"
    ) {
      return;
    }

    const requestId = ++requestIdRef.current;
    const toastId = `inline-draft-ai-${requestId}`;
    const mobileDescriptor = isMobileAiSheet ? descriptor : null;
    toastIdRef.current = toastId;
    loadingRef.current = true;
    setIsLoading(true);
    setHasResult(false);
    setLastAction(action);
    if (mobileDescriptor) {
      dispatchMobileReview({
        type: "request",
        requestId,
        descriptor: mobileDescriptor,
      });
    }
    wasEditableRef.current = editor.isEditable;
    editor.setEditable(false);

    const requestPrompt = prompt;
    const taskWrite = action.taskWrite;
    const writeOutcome: { applyProperties?: () => void } = {};
    const request = (async () => {
      if (taskWrite && newTaskWriter) {
        const outcome = await newTaskWriter.write(
          action.instruction ?? "",
          taskWrite.chip,
        );
        writeOutcome.applyProperties = outcome.applyProperties;
        return outcome.description;
      }
      return requestInlineDraftAiHtml(
        { content, command: action.command, instruction: action.instruction, projectId, taskId },
        isMobileAiSheet,
      );
    })();

    try {
      toast.loading(
        inlineDraftAiLoadingMessage(action.command, Boolean(taskWrite)),
        { id: toastId },
      );
      const html = await request;
      if (requestId !== requestIdRef.current) {
        toast.dismiss(toastId);
        return;
      }
      if (mobileDescriptor && !canRetryInlineDraftAiRequest(mobileDescriptor, mobileRevisions())) {
        dispatchMobileReview({ type: "reject", requestId });
        toast.dismiss(toastId);
        return;
      }
      setPrompt((current) => (current === requestPrompt ? "" : current));
      if (isMobileAiSheet) {
        const applied =
          mobileSourceSnapshot !== null &&
          applyInlineDraftAiProposalIfFresh({
            document: editor.state.doc,
            snapshot: mobileSourceSnapshot,
            proposal: html,
            apply: replaceScope,
          });
        if (!applied) {
          dispatchMobileReview({ type: "reject", requestId });
          notifyError(new Error("This comment changed while AI was working. The newer draft was preserved."), { action: "inline-draft-ai-stale-comment", fallback: "This comment changed while AI was working. The newer draft was preserved.", bucket: "user", toastId });
          return;
        }
        mobileSourceDraftRef.current = html;
        setMobileSourceDraft(html);
        setHasMobileDraft(true);
        setHasMobileGeneratedDraft(true);
        mobileSourceRevisionRef.current += 1;
        dispatchMobileReview({ type: "reset" });
        toast.success("Draft updated", { id: toastId });
        return;
      }
      replaceScope(
        html,
        taskWrite ? { from: 0, to: editor.state.doc.content.size } : range,
      );
      writeOutcome.applyProperties?.();
      setSelectedWriteChipKey(null);
      setHasResult(true);
      if (!isMobileAiSheet) toast.success(taskWrite ? "Task written" : "Draft updated", { id: toastId });
    } catch (error) {
      if (isMobileAiSheet) dispatchMobileReview({ type: "reject", requestId });
      const isGuidance = Boolean(error && typeof error === "object" && "isTaskWriterGuidance" in error);
      notifyError(error, { action: "inline-draft-ai-edit", fallback: "AI edit failed", toastId, ...(isGuidance ? { bucket: "user" as const } : {}) });
    } finally {
      if (requestId === requestIdRef.current) {
        loadingRef.current = false;
        setIsLoading(false);
        if (wasEditableRef.current) editor.setEditable(true);
      }
    }
  };
}
