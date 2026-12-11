import { buildFigmaEmbedSrc } from "@/lib/figma/figmaCard";

export type FigmaFullscreenFrame = { name: string; url: string };

export type FigmaFullscreenOverlay = { close: () => void };

export type FigmaFullscreenOverlayOptions = {
  title: string;
  cardUrl: string;
  images: FigmaFullscreenFrame[];
  initialIndex: number;
  figmaMarkSvg: string;
  onClose?: () => void;
};

const OVERLAY_CLASS =
  "fixed inset-0 z-popup flex flex-col bg-modalBackground/95 text-white-black";
const HEADER_CLASS =
  "flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-border-light-gray-thin bg-cardBackground px-4 py-2";
const ICON_CLASS =
  "flex size-4 shrink-0 items-center justify-center text-text-light-gray";
const TITLE_CLASS =
  "min-w-0 max-w-[280px] shrink truncate text-dense font-medium text-white-black";
const SPACER_CLASS = "min-w-0 flex-1";
const ACTION_CLASS =
  "shrink-0 text-meta text-text-light-gray transition-colors hover:text-white-black";
const BUTTON_CLASS =
  "shrink-0 cursor-pointer rounded-[4px] border border-border-light-gray-thin px-2 py-0.5 text-meta text-text-light-gray transition-colors hover:bg-hover-active hover:text-white-black disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent";
const COUNTER_CLASS = "shrink-0 text-meta text-text-light-gray";
const STAGE_CLASS =
  "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4";
const IMAGE_CLASS = "block h-full w-full object-contain";
const IFRAME_CLASS =
  "block h-full w-full rounded-[4px] border border-border-light-gray-thin";

const clampIndex = (index: number, total: number) =>
  Math.min(Math.max(index, 0), Math.max(total - 1, 0));

export const openFigmaFullscreenOverlay = ({
  title,
  cardUrl,
  images,
  initialIndex,
  figmaMarkSvg,
  onClose,
}: FigmaFullscreenOverlayOptions): FigmaFullscreenOverlay => {
  const total = images.length;
  let index = clampIndex(initialIndex, total);
  let live = false;
  let closed = false;

  const previousOverflow = document.body.style.overflow;
  const previousFocus = document.activeElement as HTMLElement | null;

  const overlay = document.createElement("div");
  overlay.className = OVERLAY_CLASS;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", title);
  overlay.dataset.figmaFullscreen = "true";

  const header = document.createElement("div");
  header.className = HEADER_CLASS;

  const icon = document.createElement("span");
  icon.className = ICON_CLASS;
  icon.innerHTML = figmaMarkSvg;

  const heading = document.createElement("span");
  heading.className = TITLE_CLASS;
  heading.dataset.figmaFullscreenTitle = "true";
  heading.textContent = title;

  const spacer = document.createElement("span");
  spacer.className = SPACER_CLASS;

  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = BUTTON_CLASS;
  prev.dataset.figmaFullscreenPrev = "true";
  prev.textContent = "Prev";
  prev.setAttribute("aria-label", "Previous Figma frame");

  const counter = document.createElement("span");
  counter.className = COUNTER_CLASS;
  counter.dataset.figmaFullscreenCounter = "true";

  const next = document.createElement("button");
  next.type = "button";
  next.className = BUTTON_CLASS;
  next.dataset.figmaFullscreenNext = "true";
  next.textContent = "Next";
  next.setAttribute("aria-label", "Next Figma frame");

  const open = document.createElement("a");
  open.className = ACTION_CLASS;
  open.dataset.figmaFullscreenOpen = "true";
  open.target = "_blank";
  open.rel = "noopener noreferrer";
  open.textContent = "Open in Figma";
  open.href = cardUrl;

  const liveButton = document.createElement("button");
  liveButton.type = "button";
  liveButton.className = BUTTON_CLASS;
  liveButton.dataset.figmaFullscreenLive = "true";
  liveButton.textContent = "Live preview";
  liveButton.setAttribute("aria-pressed", "false");

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = BUTTON_CLASS;
  closeButton.dataset.figmaFullscreenClose = "true";
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close fullscreen preview");

  const stage = document.createElement("div");
  stage.className = STAGE_CLASS;
  stage.dataset.figmaFullscreenStage = "true";

  const image = document.createElement("img");
  image.className = IMAGE_CLASS;
  image.dataset.figmaFullscreenImage = "true";
  image.setAttribute("decoding", "async");
  image.setAttribute("fetchpriority", "high");

  let iframe: HTMLIFrameElement | null = null;

  const renderFrame = () => {
    const frame = images[index];
    if (!frame) return;
    image.src = frame.url;
    image.alt = frame.name || "Figma frame";
    counter.textContent = `${index + 1} / ${total}`;
    prev.disabled = index === 0;
    next.disabled = index === total - 1;
  };

  const renderMode = () => {
    const staticFrame = !live;
    const paged = staticFrame && total > 1;
    prev.hidden = !paged;
    counter.hidden = !paged;
    next.hidden = !paged;
    image.hidden = !staticFrame;
    if (iframe) iframe.hidden = !live;
    liveButton.textContent = live ? "Static preview" : "Live preview";
    liveButton.setAttribute("aria-pressed", live ? "true" : "false");
  };

  const mountIframe = () => {
    if (iframe) return;
    iframe = document.createElement("iframe");
    iframe.src = buildFigmaEmbedSrc(cardUrl);
    iframe.className = IFRAME_CLASS;
    iframe.dataset.figmaFullscreenIframe = "true";
    iframe.title = title;
    iframe.setAttribute("allowfullscreen", "true");
    stage.append(iframe);
  };

  const step = (delta: number) => {
    const target = clampIndex(index + delta, total);
    if (target === index) return;
    index = target;
    renderFrame();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", handleKeyDown, true);
    overlay.removeEventListener("click", holdInside);
    overlay.removeEventListener("mousedown", holdInside);
    overlay.remove();
    document.body.style.overflow = previousOverflow;
    if (previousFocus && typeof previousFocus.focus === "function") {
      previousFocus.focus();
    }
    onClose?.();
  };

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab") return;
    event.stopPropagation();
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (live || total < 2) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      step(-1);
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      step(1);
    }
  }

  function holdInside(event: Event) {
    event.stopPropagation();
  }

  const toggleLive = () => {
    live = !live;
    if (live) mountIframe();
    renderMode();
  };

  const onStageClick = (event: Event) => {
    if (event.target === stage) close();
  };

  prev.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  liveButton.addEventListener("click", toggleLive);
  closeButton.addEventListener("click", close);
  stage.addEventListener("click", onStageClick);
  overlay.addEventListener("click", holdInside);
  overlay.addEventListener("mousedown", holdInside);
  window.addEventListener("keydown", handleKeyDown, true);

  header.append(icon, heading, spacer, prev, counter, next, open, liveButton, closeButton);
  stage.append(image);
  overlay.append(header, stage);

  renderFrame();
  renderMode();

  document.body.style.overflow = "hidden";
  document.body.append(overlay);
  closeButton.focus();

  return { close };
};
