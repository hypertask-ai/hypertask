import { getActiveAccountId } from "@/lib/auth/accounts";
import {
  buildFigmaEmbedSrc,
  FIGMA_PREVIEW_MAX_IMAGES,
  isSecureUrl,
  loadFigmaPreview,
  parseFigmaDisplayTitle,
  parseHttpsFigmaUrl,
  type FigmaPreviewData,
  type FigmaPreviewScope,
} from "@/lib/figma/figmaCard";
import {
  FIGMA_CONNECTION_VERSION_COOKIE,
  FIGMA_OAUTH_START_PATH,
} from "@/lib/figma/paths";
import {
  openFigmaFullscreenOverlay,
  type FigmaFullscreenOverlay,
} from "./figmaFullscreenOverlay";

export type FigmaCardElement = HTMLElement & { destroy: () => void };

const CARD_CLASS =
  "my-2 w-[95%] max-w-[760px] overflow-hidden rounded-[4px] border border-border-light-gray-thin bg-cardBackground text-white-black";
const HEADER_CLASS =
  "flex min-h-9 flex-wrap items-center gap-2 px-2 py-1";
const HEADER_LINK_CLASS = "flex min-w-0 flex-1 items-center gap-2";
const ICON_CLASS =
  "flex size-4 shrink-0 items-center justify-center text-text-light-gray";
const TITLE_CLASS =
  "min-w-0 flex-1 truncate text-dense font-medium text-white-black";
const TAG_CLASS = "shrink-0 text-meta text-text-light-gray";
const ACTION_CLASS =
  "shrink-0 text-meta text-text-light-gray transition-colors hover:text-white-black";
const BUTTON_CLASS =
  "shrink-0 cursor-pointer rounded-[4px] border border-border-light-gray-thin px-2 py-0.5 text-meta text-text-light-gray transition-colors hover:bg-hover-active hover:text-white-black";
const CONNECT_CLASS =
  "shrink-0 cursor-pointer text-meta text-text-light-gray underline-offset-2 transition-colors hover:text-white-black hover:underline";
const BODY_CLASS = "border-t border-border-light-gray-thin";
const LOADING_CLASS = "h-24 w-full animate-pulse bg-hover-active";
const GALLERY_CLASS = "flex max-h-[420px] gap-1 overflow-hidden p-1";const FRAME_BUTTON_CLASS =
  "relative min-w-0 flex-1 cursor-pointer overflow-hidden rounded-[4px] bg-cardBackground";
const IMAGE_CLASS = "block h-full max-h-[420px] w-full object-contain";
const IFRAME_CLASS = "block h-[500px] w-full border-0";

const FIGMA_MARK_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8.2 24a4.4 4.4 0 0 1-4.4-4.4 4.4 4.4 0 0 1 4.4-4.4h4.4v4.4A4.4 4.4 0 0 1 8.2 24Zm-.02-7.3a2.9 2.9 0 0 0-2.9 2.9 2.9 2.9 0 0 0 2.9 2.9 2.9 2.9 0 0 0 2.9-2.9v-2.9H8.18ZM8.2 14.7a4.4 4.4 0 0 1-4.4-4.4 4.4 4.4 0 0 1 4.4-4.35h4.4v8.75H8.2Zm-.02-7.3a2.9 2.9 0 0 0-2.9 2.9 2.9 2.9 0 0 0 2.9 2.9h2.9V7.4H8.18ZM8.2 5.5A4.4 4.4 0 0 1 3.8 1.1 4.4 4.4 0 0 1 8.2 0h4.4v5.5H8.2Zm-.02-4.05A2.9 2.9 0 0 0 5.28 4.35 2.9 2.9 0 0 0 8.18 7.25h2.9V1.45H8.18ZM16 14.7a4.4 4.4 0 1 1 0-8.8 4.4 4.4 0 0 1 0 8.8Zm0-7.3a2.9 2.9 0 1 0 0 5.8 2.9 2.9 0 0 0 0-5.8ZM16 8.75h-3.4V0H16a4.4 4.4 0 0 1 0 8.75Zm0-7.3h-1.9v5.8H16a2.9 2.9 0 0 0 0-5.8Z"/></svg>';

const readConnectionVersion = () => {
  if (typeof document === "undefined") return "";
  const prefix = `${FIGMA_CONNECTION_VERSION_COOKIE}=`;
  const cookie = document.cookie
    .split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(prefix));
  return cookie ? cookie.slice(prefix.length) : "";
};

export const readPreviewScope = (): FigmaPreviewScope => ({
  accountId: getActiveAccountId(),
  connectionVersion: readConnectionVersion(),
});

const usablePreviewImages = (
  data: FigmaPreviewData,
): { name: string; url: string }[] => {
  const images = Array.isArray(data.previewImages) ? data.previewImages : [];
  const usable = images
    .filter((image) => Boolean(image) && isSecureUrl(image.url))
    .slice(0, FIGMA_PREVIEW_MAX_IMAGES);
  if (usable.length > 0) return usable;

  return isSecureUrl(data.thumbnailUrl)
    ? [{ name: data.title ?? "Figma preview", url: data.thumbnailUrl }]
    : [];
};

type CardBodyMode = "hidden" | "static" | "live";

const createInlineIframe = ({
  cardUrl,
  title,
}: {
  cardUrl: string;
  title: string;
}) => {
  const iframe = document.createElement("iframe");
  iframe.src = buildFigmaEmbedSrc(cardUrl);
  iframe.className = IFRAME_CLASS;
  iframe.title = title;
  iframe.setAttribute("allowfullscreen", "true");
  iframe.setAttribute("loading", "lazy");
  return iframe;
};

export const createFigmaCardElement = ({
  figmaUrl,
  openFileLinks = false,
}: {
  figmaUrl: string;
  openFileLinks?: boolean;
}): FigmaCardElement => {
  const safeUrl = parseHttpsFigmaUrl(figmaUrl);
  const cardUrl = safeUrl ? safeUrl.toString() : "";
  const canOpenFile = openFileLinks && Boolean(safeUrl);

  const root: FigmaCardElement = Object.assign(document.createElement("div"), {
    destroy: () => {},
  });
  root.dataset.figmaEmbedCard = "true";
  root.className = CARD_CLASS;
  root.setAttribute("contenteditable", "false");

  const slugTitle = parseFigmaDisplayTitle(cardUrl);
  let destroyed = false;
  let observer: IntersectionObserver | null = null;
  let iframe: HTMLIFrameElement | null = null;
  let gallery: HTMLDivElement | null = null;
  let skeleton: HTMLDivElement | null = null;
  let activeFullscreen: FigmaFullscreenOverlay | null = null;
  let mode: CardBodyMode = "hidden";
  const currentImages: { name: string; url: string }[] = [];

  const header = document.createElement("div");
  header.className = HEADER_CLASS;
  header.dataset.figmaCardHeader = "true";

  const icon = document.createElement("span");
  icon.className = ICON_CLASS;
  icon.innerHTML = FIGMA_MARK_SVG;

  const title = document.createElement("span");
  title.className = TITLE_CLASS;
  title.dataset.figmaCardTitle = "true";
  title.textContent = slugTitle;

  const tag = document.createElement("span");
  tag.className = TAG_CLASS;
  tag.textContent = "Figma";

  const open = document.createElement("a");
  open.className = ACTION_CLASS;
  open.target = "_blank";
  open.rel = "noopener noreferrer";
  open.textContent = "Open in Figma";
  if (safeUrl) open.href = cardUrl;
  else open.hidden = true;

  const live = document.createElement("button");
  live.type = "button";
  live.dataset.figmaEmbedPreview = "true";
  live.className = BUTTON_CLASS;
  live.textContent = "Live preview";
  live.setAttribute("aria-pressed", "false");
  live.setAttribute("aria-label", "Load live Figma preview");

  const connect = document.createElement("a");
  connect.className = CONNECT_CLASS;
  connect.dataset.figmaCardConnect = "true";
  connect.textContent = "Connect Figma";
  connect.hidden = true;

  const body = document.createElement("div");
  body.className = BODY_CLASS;
  body.dataset.figmaCardBody = "true";
  body.hidden = true;

  if (canOpenFile) {
    const headerLink = document.createElement("a");
    headerLink.className = HEADER_LINK_CLASS;
    headerLink.dataset.figmaCardHeaderLink = "true";
    headerLink.href = cardUrl;
    headerLink.target = "_blank";
    headerLink.rel = "noopener noreferrer";
    headerLink.append(icon, title, tag);
    header.append(headerLink);
  } else {
    header.append(icon, title, tag);
  }
  header.append(open, live, connect);
  root.append(header, body);

  const stopPropagation = (event: Event) => event.stopPropagation();

  const renderMode = () => {
    body.hidden = mode === "hidden";
    if (gallery) gallery.hidden = mode !== "static";
    if (iframe) iframe.hidden = mode !== "live";
    live.textContent = mode === "live" ? "Hide preview" : "Live preview";
    live.setAttribute("aria-pressed", mode === "live" ? "true" : "false");
    skeleton?.remove();
    skeleton = null;
  };

  const hasGallery = () => Boolean(gallery && gallery.childElementCount > 0);

  const setMode = (wanted: CardBodyMode) => {
    const next = wanted === "static" && !hasGallery() ? "hidden" : wanted;
    if (next === "live" && !iframe) {
      iframe = createInlineIframe({
        cardUrl,
        title: title.textContent ?? "Figma design",
      });
      body.append(iframe);
    }
    mode = next;
    renderMode();
  };

  const showLoading = () => {
    skeleton?.remove();
    skeleton = document.createElement("div");
    skeleton.className = LOADING_CLASS;
    skeleton.dataset.figmaCardLoading = "true";
    body.append(skeleton);
    body.hidden = false;
  };

  const collapseToHeader = () => {
    if (mode === "live") return;
    body.replaceChildren();
    iframe = null;
    gallery = null;
    skeleton = null;
    mode = "hidden";
    renderMode();
  };

  const openFullscreen = (index: number) => {
    if (destroyed || activeFullscreen || currentImages.length === 0) return;
    activeFullscreen = openFigmaFullscreenOverlay({
      title: title.textContent || "Figma design",
      cardUrl,
      images: currentImages.map((frame) => ({ ...frame })),
      initialIndex: index,
      figmaMarkSvg: FIGMA_MARK_SVG,
      onClose: () => {
        activeFullscreen = null;
      },
    });
  };

  const renderImages = (images: { name: string; url: string }[]) => {
    currentImages.splice(0, currentImages.length, ...images);

    const nextGallery = document.createElement("div");
    nextGallery.className = GALLERY_CLASS;
    nextGallery.dataset.figmaCardGallery = "true";

    images.forEach(({ name, url }, index) => {
      let frame: HTMLAnchorElement | HTMLButtonElement;
      if (canOpenFile) {
        const link = document.createElement("a");
        link.href = cardUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.setAttribute("aria-label", "Open in Figma");
        frame = link;
      } else {
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute("aria-label", "Open Figma preview fullscreen");
        button.addEventListener("click", () => openFullscreen(index));
        frame = button;
      }
      frame.className = FRAME_BUTTON_CLASS;
      frame.dataset.figmaCardFrame = "true";

      const image = document.createElement("img");
      image.src = url;
      image.alt = name || "Figma frame";
      image.setAttribute("loading", "lazy");
      image.setAttribute("decoding", "async");
      image.setAttribute("fetchpriority", "low");
      image.className = IMAGE_CLASS;
      image.addEventListener("error", () => {
        frame.remove();
        if (nextGallery.childElementCount === 0) collapseToHeader();
      });

      frame.append(image);
      nextGallery.append(frame);
    });

    if (nextGallery.childElementCount === 0) {
      currentImages.length = 0;
      collapseToHeader();
      return;
    }

    gallery?.remove();
    gallery = nextGallery;
    body.append(gallery);
    setMode("static");
  };

  const showConnect = () => {
    const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    connect.href = `${FIGMA_OAUTH_START_PATH}?returnTo=${encodeURIComponent(returnTo)}`;
    connect.hidden = false;
  };

  const applyPreview = (data: FigmaPreviewData) => {
    if (destroyed) return;

    const apiTitle = typeof data.title === "string" ? data.title.trim() : "";
    if (apiTitle) title.textContent = apiTitle;
    if (data.canConnectFigma) showConnect();

    const images = usablePreviewImages(data);
    if (images.length === 0) {
      collapseToHeader();
      return;
    }
    const stayingLive = mode === "live";
    renderImages(images);
    if (stayingLive) setMode("live");
  };

  const load = () => {
    if (destroyed || !safeUrl) return;
    showLoading();
    loadFigmaPreview(cardUrl, readPreviewScope(), readPreviewScope)
      .then(applyPreview)
      .catch(() => {
        if (!destroyed) collapseToHeader();
      });
  };

  live.addEventListener("click", () => {
    if (destroyed || !safeUrl) return;
    setMode(mode === "live" ? "static" : "live");
  });
  root.addEventListener("click", stopPropagation);
  root.addEventListener("mousedown", stopPropagation);

  if (!safeUrl) {
    body.hidden = true;
  } else if (typeof IntersectionObserver === "function") {
    observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer?.disconnect();
        observer = null;
        load();
      },
      { rootMargin: "200px" },
    );
    observer.observe(root);
  } else {
    load();
  }

  root.destroy = () => {
    destroyed = true;
    activeFullscreen?.close();
    activeFullscreen = null;
    observer?.disconnect();
    observer = null;
    root.removeEventListener("click", stopPropagation);
    root.removeEventListener("mousedown", stopPropagation);
    iframe = null;
  };

  return root;
};

export const hydrateFigmaCards = (
  container: HTMLElement,
  options: { openFileLinks?: boolean } | boolean = {},
): (() => void) => {
  const openFileLinks =
    typeof options === "boolean" ? options : options.openFileLinks === true;
  const cards: { card: FigmaCardElement; placeholder: HTMLElement }[] = [];

  container
    .querySelectorAll<HTMLElement>("[data-figma-card-url]")
    .forEach((placeholder) => {
      const trusted = parseHttpsFigmaUrl(
        placeholder.getAttribute("data-figma-card-url") ?? "",
      );
      if (!trusted) {
        placeholder.remove();
        return;
      }

      const card = createFigmaCardElement({
        figmaUrl: trusted.toString(),
        openFileLinks,
      });
      cards.push({ card, placeholder });
      placeholder.replaceWith(card);
    });

  return () => {
    cards.forEach(({ card, placeholder }) => {
      card.destroy();
      card.replaceWith(placeholder);
    });
  };
};
