import type {
  ClipboardEvent as ReactClipboardEvent,
  DragEvent as ReactDragEvent,
  FormEvent,
} from "react";
import { DOMSerializer } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";

import type { InlineDraftAiRange } from "@/components/RTE/Components/inlineDraftAi";
import styles from "@/styles/tiptap.module.scss";
import { sanitizeAiHtml } from "@/utils/helperFunctions/sanitizeHtml";

export function selectedHtml(editor: Editor, range: InlineDraftAiRange) {
  const wrapper = document.createElement("div");
  const fragment = editor.state.doc.slice(range.from, range.to).content;
  wrapper.appendChild(
    DOMSerializer.fromSchema(editor.schema).serializeFragment(fragment),
  );
  return wrapper.innerHTML;
}

function focusablesIn(root: HTMLElement) {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'input:not([disabled]), button:not([disabled])',
    ),
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function cycleFocusWithin(root: HTMLElement, event: KeyboardEvent) {
  const items = focusablesIn(root);
  if (items.length === 0) return;

  event.preventDefault();
  event.stopPropagation();

  const active = document.activeElement as HTMLElement | null;
  const index = active ? items.indexOf(active) : -1;
  const nextIndex = event.shiftKey
    ? (index <= 0 ? items.length - 1 : index - 1)
    : (index + 1) % items.length;
  items[nextIndex]?.focus();
}

export function stripEditablePlaceholderMetadata(root: ParentNode) {
  root.querySelectorAll<HTMLElement>("[data-placeholder]").forEach((node) => {
    node.classList.remove(styles.is_editor_empty);
    node.removeAttribute("data-placeholder");
    if (!node.className) node.removeAttribute("class");
  });
}

const EMPTY_EDITABLE_CONTAINER_TAGS = new Set([
  "A",
  "BLOCKQUOTE",
  "BR",
  "CODE",
  "DIV",
  "EM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "OL",
  "P",
  "PRE",
  "S",
  "SPAN",
  "STRONG",
  "U",
  "UL",
]);

function hasMeaningfulEditableContent(node: Node): boolean {
  if (node.nodeType === 3) return Boolean(node.textContent?.trim());
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  if (
    element.hasAttribute("data-type") ||
    !EMPTY_EDITABLE_CONTAINER_TAGS.has(element.tagName)
  ) {
    return true;
  }
  return Array.from(element.childNodes).some(hasMeaningfulEditableContent);
}

export function sanitizedEditableHtml(event: FormEvent<HTMLDivElement>) {
  const clone = event.currentTarget.cloneNode(true) as HTMLDivElement;
  stripEditablePlaceholderMetadata(clone);
  if (!Array.from(clone.childNodes).some(hasMeaningfulEditableContent)) return "";
  return sanitizeAiHtml(clone.innerHTML);
}

function placeCaretAtDropPoint(event: ReactDragEvent<HTMLDivElement>) {
  const documentWithCaret = event.currentTarget.ownerDocument as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const range = documentWithCaret.caretRangeFromPoint
    ? documentWithCaret.caretRangeFromPoint(event.clientX, event.clientY)
    : (() => {
        const position = documentWithCaret.caretPositionFromPoint?.(
          event.clientX,
          event.clientY,
        );
        if (!position) return null;
        const nextRange = documentWithCaret.createRange();
        nextRange.setStart(position.offsetNode, position.offset);
        nextRange.collapse(true);
        return nextRange;
      })();
  const selection = documentWithCaret.getSelection();
  if (
    !range ||
    !selection ||
    !event.currentTarget.contains(range.startContainer)
  ) {
    return false;
  }
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

export function insertSanitizedEditableTransfer(
  event:
    | ReactClipboardEvent<HTMLDivElement>
    | ReactDragEvent<HTMLDivElement>,
) {
  event.preventDefault();
  const transfer = "clipboardData" in event ? event.clipboardData : event.dataTransfer;
  const rawHtml = transfer.getData("text/html");
  const html = sanitizeAiHtml(rawHtml);
  const text = transfer.getData("text/plain");
  if (!rawHtml && !text) return;

  if ("dataTransfer" in event && !placeCaretAtDropPoint(event)) return;
  if (html) {
    document.execCommand("insertHTML", false, html);
  } else {
    document.execCommand("insertText", false, text);
  }
}
