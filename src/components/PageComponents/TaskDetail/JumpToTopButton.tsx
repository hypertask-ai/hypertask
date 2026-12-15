"use client";

import { useEffect, useState } from "react";
import type { RefObject } from "react";
import { ArrowUp } from "lucide-react";
import Tooltip from "@/components/Common/Tooltip";
import { useFlag } from "@/hooks/useFlag";
import taskDetailConfig from "@/lib/configs/taskDetail.config";
import { HTPR_8998_JUMP_TO_TOP_FLAG } from "@/lib/flags/definitions/htpr-8998-jump-to-top";

const SCROLL_THRESHOLD = 320;

function scrollTopFor(element: HTMLDivElement | null) {
  if (element) return element.scrollTop;
  return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
}

function scrollToTopOf(element: HTMLDivElement | null) {
  const reduced = typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const behavior: ScrollBehavior = reduced ? "auto" : "smooth";
  if (element) element.scrollTo({ top: 0, behavior });
  else window.scrollTo({ top: 0, behavior });
}

function isTypingElement(raw: EventTarget | null) {
  if (!(raw instanceof window.HTMLElement)) return false;
  const tag = raw.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" ||
    raw.isContentEditable ||
    Boolean(raw.closest('[contenteditable="true"], [contenteditable=""], .ProseMirror'));
}

function isTypingTarget(target: EventTarget | null) {
  return isTypingElement(target) || isTypingElement(document.activeElement);
}

const JumpToTopButton = ({ scrollElementRef }: { scrollElementRef?: RefObject<HTMLDivElement | null> }) => {
  const jumpToTopEnabled = useFlag(HTPR_8998_JUMP_TO_TOP_FLAG);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!jumpToTopEnabled) return;
    const element = scrollElementRef?.current ?? null;
    const target: EventTarget = element ?? window;
    const update = () => setVisible(scrollTopFor(element) > SCROLL_THRESHOLD);
    update();
    target.addEventListener("scroll", update, { passive: true });
    return () => target.removeEventListener("scroll", update);
  }, [jumpToTopEnabled, scrollElementRef]);

  useEffect(() => {
    if (!jumpToTopEnabled) return;
    let lastG: number | null = null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (isTypingTarget(event.target)) {
        lastG = null;
        return;
      }
      if (event.key.toLowerCase() !== "g") {
        lastG = null;
        return;
      }
      const now = Date.now();
      if (lastG !== null && now - lastG <= taskDetailConfig.delays.doubleKeyPress) {
        lastG = null;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        scrollToTopOf(scrollElementRef?.current ?? null);
      } else {
        lastG = now;
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [jumpToTopEnabled, scrollElementRef]);

  return jumpToTopEnabled && visible ? (
    <button
      type="button"
      aria-label="Jump to top"
      onClick={() => scrollToTopOf(scrollElementRef?.current ?? null)}
      className="fixed bottom-20 right-4 z-menu flex h-10 w-10 items-center justify-center rounded-full [.ht-square-corners_&]:rounded-[4px] border border-light-black-border-1 bg-back-button text-white-black shadow-customshadow-2 transition-colors hover:bg-hover-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-container-outline md:bottom-6 md:right-6"
    >
      <ArrowUp size={18} strokeWidth={1.75} />
      <Tooltip portal left={0} bottom={0} text="Jump to top" keyCombination={["G", "G"]} />
    </button>
  ) : null;
};

export default JumpToTopButton;
