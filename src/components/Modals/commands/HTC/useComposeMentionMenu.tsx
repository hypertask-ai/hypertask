import { useCallback, useEffect, useRef, useState } from "react";
import { MentionListRows } from "@/components/AI_CHAT/MentionListComp";
import {
  firstSelectableMentionIndex,
  nextSelectableMentionIndex,
} from "@/components/RTE/mentionNavigation";
import {
  detectMentionQuery,
  filterComposeMentionItems,
  insertMentionText,
  placeMentionAnchor,
  syncAnchoredMentions,
  toComposeTaskMention,
  type AnchoredComposeMention,
} from "@/lib/ai/taskWriterMentions";
import type { MentionItem } from "@/models/model";

const MENU_DOM_ID = "ht-compose-task-mention-menu";
const MENU_ROWS_DOM_ID = "ht-compose-task-mention-rows";
const MENU_WIDTH = 288;
const MENU_MAX_HEIGHT = 224;
const SEARCH_DEBOUNCE_MS = 80;
const HYPER_AI_ID = Number(process.env.NEXT_PUBLIC_HYPERAI_ID || "332");
const HEADING_TYPES = ["peopleHeading", "agentHeading"];

const MIRROR_PROPS = [
  "boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle",
  "fontStyle", "fontVariant", "fontWeight", "fontStretch", "fontSize", "lineHeight",
  "fontFamily", "textAlign", "textTransform", "textIndent", "textDecoration",
  "letterSpacing", "wordSpacing", "tabSize",
] as const;

function caretViewportRect(el: HTMLTextAreaElement, index: number) {
  const cs = getComputedStyle(el);
  const div = document.createElement("div");
  const s = div.style;
  s.position = "absolute";
  s.visibility = "hidden";
  s.whiteSpace = "pre-wrap";
  s.wordWrap = "break-word";
  s.overflow = "hidden";
  for (const p of MIRROR_PROPS) s[p] = cs[p];
  div.textContent = el.value.slice(0, index);
  const marker = document.createElement("span");
  marker.textContent = el.value.slice(index) || ".";
  div.appendChild(marker);
  document.body.appendChild(div);
  const lineHeight = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
  const caretTop = marker.offsetTop + parseFloat(cs.borderTopWidth);
  const caretLeft = marker.offsetLeft + parseFloat(cs.borderLeftWidth);
  document.body.removeChild(div);
  const rect = el.getBoundingClientRect();
  const top = rect.top + caretTop - el.scrollTop;
  const left = rect.left + caretLeft - el.scrollLeft;
  return { top, left, bottom: top + lineHeight };
}

type Placement = { left: number; width: number } & (
  | { top: number; bottom?: undefined }
  | { bottom: number; top?: undefined }
);

export function useComposeMentionMenu({
  projectId,
  textAreaRef,
  value,
  setValue,
}: {
  projectId: number | undefined;
  textAreaRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  setValue: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<MentionItem[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [mentions, setMentions] = useState<AnchoredComposeMention[]>([]);

  const openRef = useRef(false);
  const itemsRef = useRef<MentionItem[]>([]);
  const indexRef = useRef(0);
  const tokenStartRef = useRef(0);
  const generationRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const consumedKeyRef = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const anchorsRef = useRef<AnchoredComposeMention[]>([]);
  const syncedTextRef = useRef("");

  const clearTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const close = useCallback(() => {
    generationRef.current += 1;
    clearTimer();
    controllerRef.current?.abort();
    controllerRef.current = null;
    openRef.current = false;
    itemsRef.current = [];
    indexRef.current = 0;
    setOpen(false);
    setItems([]);
    setSelectedIndex(0);
    setLoading(false);
  }, [clearTimer]);

  const reset = useCallback(() => {
    syncedTextRef.current = textAreaRef.current?.value ?? "";
    anchorsRef.current = [];
    setMentions([]);
    close();
  }, [close, textAreaRef]);

  const syncAnchors = useCallback((nextText: string): AnchoredComposeMention[] => {
    if (syncedTextRef.current === nextText) return anchorsRef.current;
    const next = syncAnchoredMentions(syncedTextRef.current, nextText, anchorsRef.current);
    syncedTextRef.current = nextText;
    anchorsRef.current = next;
    setMentions(next);
    return next;
  }, []);

  useEffect(() => { syncAnchors(value); }, [syncAnchors, value]);

  const computePlacement = useCallback((tokenStart: number): Placement | null => {
    const el = textAreaRef.current;
    if (!el) return null;
    const caret = caretViewportRect(el, tokenStart);
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    const viewportWidth = viewport?.width ?? window.innerWidth;
    const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
    const left = Math.max(viewportLeft + 8, Math.min(caret.left, viewportLeft + viewportWidth - MENU_WIDTH - 8));
    const openUp = caret.bottom + MENU_MAX_HEIGHT + 8 > viewportBottom;
    return openUp
      ? { left, width: MENU_WIDTH, bottom: window.innerHeight - caret.top + 4 }
      : { left, width: MENU_WIDTH, top: caret.bottom + 4 };
  }, [textAreaRef]);

  const load = useCallback((query: string, tokenStart: number) => {
    const generation = ++generationRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    const params = new URLSearchParams({ param: query || "all", projectId: String(projectId ?? 0) });
    fetch(`/api/tasks/searchByParam?${params.toString()}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: unknown) => {
        if (generationRef.current !== generation) return;
        const found = Array.isArray(data) ? filterComposeMentionItems(data as MentionItem[], HYPER_AI_ID) : [];
        const firstSelectable = firstSelectableMentionIndex(found, HEADING_TYPES);
        itemsRef.current = found;
        indexRef.current = firstSelectable;
        setItems(found);
        setSelectedIndex(firstSelectable);
        setLoading(false);
        if (!found.length) close();
      })
      .catch(() => {
        if (generationRef.current !== generation) return;
        close();
      });
  }, [close, projectId]);

  const handleInput = useCallback((nextValue: string, caret: number): boolean => {
    const token = detectMentionQuery(nextValue, caret, syncAnchors(nextValue));
    if (!token || projectId === undefined) {
      close();
      return false;
    }
    tokenStartRef.current = token.tokenStart;
    if (!openRef.current) {
      openRef.current = true;
      setOpen(true);
    }
    generationRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    itemsRef.current = [];
    indexRef.current = 0;
    setItems([]);
    setSelectedIndex(0);
    setLoading(true);
    setPlacement(computePlacement(token.tokenStart));
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      load(token.query, token.tokenStart);
    }, token.query ? SEARCH_DEBOUNCE_MS : 0);
    return true;
  }, [clearTimer, close, computePlacement, load, projectId, syncAnchors]);

  const onCaretMove = useCallback(() => {
    const el = textAreaRef.current;
    if (!el) return;
    if (consumedKeyRef.current) {
      consumedKeyRef.current = false;
      return;
    }
    handleInput(el.value, el.selectionStart ?? el.value.length);
  }, [handleInput, textAreaRef]);

  const select = useCallback((target: number) => {
    const item = itemsRef.current[target];
    const mention = item ? toComposeTaskMention(item) : null;
    const el = textAreaRef.current;
    if (!mention || !el) return;
    const caret = el.selectionStart ?? el.value.length;
    const tokenStart = tokenStartRef.current;
    const { nextValue, nextCaret } = insertMentionText(el.value, tokenStart, caret, mention.displayName);
    const next = placeMentionAnchor(
      syncAnchoredMentions(el.value, nextValue, anchorsRef.current),
      { start: tokenStart, end: tokenStart + 1 + mention.displayName.length, mention },
    );
    syncedTextRef.current = nextValue;
    anchorsRef.current = next;
    setMentions(next);
    setValue(nextValue);
    consumedKeyRef.current = true;
    close();
    requestAnimationFrame(() => {
      el.focus({ preventScroll: true });
      el.setSelectionRange(nextCaret, nextCaret);
    });
  }, [close, setValue, textAreaRef]);

  const onKeyDown = useCallback((event: React.KeyboardEvent): boolean => {
    if (!openRef.current) return false;
    const list = itemsRef.current;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = nextSelectableMentionIndex(list, indexRef.current, event.key === "ArrowDown" ? 1 : -1, HEADING_TYPES);
      if (next < 0) return false;
      event.preventDefault();
      indexRef.current = next;
      setSelectedIndex(next);
      consumedKeyRef.current = true;
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      if (!list[indexRef.current]) return false;
      event.preventDefault();
      event.stopPropagation();
      select(indexRef.current);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return true;
    }
    return false;
  }, [close, select]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current?.contains(target) || textAreaRef.current?.contains(target)) return;
      close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, close, textAreaRef]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    controllerRef.current?.abort();
  }, []);

  const menu = open && placement ? (
    <div
      ref={menuRef}
      id={MENU_DOM_ID}
      data-compose-mention-menu
      style={{
        position: "fixed",
        left: placement.left,
        width: placement.width,
        ...(placement.top !== undefined ? { top: placement.top } : { bottom: placement.bottom }),
      }}
      className="z-popup rounded-md shadow-xl bg-modalBackground"
      onMouseDown={(event) => event.preventDefault()}
    >
      <MentionListRows
        id={MENU_ROWS_DOM_ID}
        isLoading={loading}
        hasItems={items.length > 0}
        noResults={!loading && items.length === 0}
        selectedIndex={selectedIndex}
        setSelectedIndex={(next) => {
          const resolved = typeof next === "function" ? next(indexRef.current) : next;
          indexRef.current = resolved;
          setSelectedIndex(resolved);
        }}
        ignoreItems={HEADING_TYPES}
        items={items}
        selectItem={select}
      />
    </div>
  ) : null;

  return { open, onKeyDown, onInput: handleInput, onCaretMove, close, reset, mentions, menu };
}
