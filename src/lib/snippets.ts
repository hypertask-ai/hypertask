import type { UserId } from "@/lib/ids";
import type { Editor } from "@tiptap/core";

export type ISnippet = {
  id: string;
  title: string;
  content: string;
  createdAt: string;
};

export const OPEN_COMMENT_SNIPPET_EVENT = "hypertask:open-comment-snippet";

const SNIPPET_DRAFT_HANDOFF_KEY = "snippet-draft-handoff";

export const putSnippetDraftHandoff = (
  userId: UserId | number | undefined,
  html: string
) => {
  try {
    if (!html || !userId) {
      sessionStorage.removeItem(SNIPPET_DRAFT_HANDOFF_KEY);
      return;
    }
    sessionStorage.setItem(
      SNIPPET_DRAFT_HANDOFF_KEY,
      JSON.stringify({ userId, html })
    );
  } catch (error) {
    console.warn("[snippets] Could not store the snippet draft", error instanceof Error ? error.name : "unknown");
  }
};

export const takeSnippetDraftHandoff = (userId: UserId | number | undefined) => {
  try {
    const stored = sessionStorage.getItem(SNIPPET_DRAFT_HANDOFF_KEY);
    if (!stored) return "";
    sessionStorage.removeItem(SNIPPET_DRAFT_HANDOFF_KEY);
    if (!userId) return "";
    const parsed: unknown = JSON.parse(stored);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as { userId?: unknown }).userId !== userId ||
      typeof (parsed as { html?: unknown }).html !== "string"
    ) {
      return "";
    }
    return (parsed as { html: string }).html;
  } catch {
    return "";
  }
};

let cachedSnippets: ISnippet[] | null = null;
let snippetsRequest: Promise<ISnippet[]> | null = null;
let lastFocusedEditor: Editor | null = null;
let forcedPickerEditor: Editor | null = null;
const editorsByMode = new Map<string, Editor>();
const editorReadyListeners = new Set<(mode: string, editor: Editor) => void>();

export const getSnippets = async () => {
  if (cachedSnippets) return cachedSnippets;
  if (snippetsRequest) return snippetsRequest;

  snippetsRequest = fetch("/api/users/preferences")
    .then(async (response) => {
      if (!response.ok) throw new Error("Failed to load snippets");
      const data = await response.json();
      cachedSnippets = Array.isArray(data.settings?.snippets)
        ? data.settings.snippets
        : [];
      return cachedSnippets!;
    })
    .finally(() => {
      snippetsRequest = null;
    });

  return snippetsRequest;
};

export const setCachedSnippets = (snippets: ISnippet[]) => {
  cachedSnippets = snippets;
};

export const registerTiptapEditor = (
  mode: string,
  editor: Editor,
) => {
  editorsByMode.set(mode, editor);
  editorReadyListeners.forEach((listener) => listener(mode, editor));
};

export const subscribeTiptapEditorReady = (
  listener: (mode: string, editor: Editor) => void,
) => {
  editorReadyListeners.add(listener);
  return () => {
    editorReadyListeners.delete(listener);
  };
};

export const focusTiptapEditor = (editor: Editor) => {
  lastFocusedEditor = editor;
};

export const unregisterTiptapEditor = (mode: string, editor: Editor) => {
  if (editorsByMode.get(mode) === editor) editorsByMode.delete(mode);
  if (lastFocusedEditor === editor) lastFocusedEditor = null;
  if (forcedPickerEditor === editor) forcedPickerEditor = null;
};

export const getLastFocusedTiptapEditor = () => lastFocusedEditor;

export const getTiptapEditorForMode = (mode: string) =>
  editorsByMode.get(mode) ?? null;

export const openSnippetPicker = (editor = lastFocusedEditor) => {
  if (!editor || editor.isDestroyed) return false;
  forcedPickerEditor = editor;
  editor.chain().focus().insertContent(";").run();
  return true;
};

export const isForcedSnippetPicker = (editor: Editor) =>
  forcedPickerEditor === editor;

export const clearForcedSnippetPicker = (editor: Editor) => {
  if (forcedPickerEditor === editor) forcedPickerEditor = null;
};

export const requestCommentSnippetPicker = () => {
  window.dispatchEvent(new CustomEvent(OPEN_COMMENT_SNIPPET_EVENT));
};
