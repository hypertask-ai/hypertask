import type { Editor } from "@tiptap/react";

import type { NewTaskWriteChip } from "@/lib/ai/newTaskWrite";
import { AI_SUGGEST_REPLY_EVENT } from "@/lib/constants/aiEvents";
import { tiptapForwardSlashRoute } from "@/lib/constants/APIRouteConstants";
import { cycleFocusWithin } from "@/lib/inlineDraftAiDom";
import { sanitizeAiHtml } from "@/utils/helperFunctions/sanitizeHtml";
import {
  isSuggestReplyShortcut,
  type InlineDraftAiRequestDescriptor,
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
