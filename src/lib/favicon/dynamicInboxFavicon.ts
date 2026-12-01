export const INBOX_FAVICON_COUNT_ATTRIBUTE = "data-inbox-favicon-count";
export const INBOX_FAVICON_BASE_ICON = "/icon-192x192.png";
export const INBOX_FAVICON_SIZE = 64;
export const INBOX_FAVICON_MAX_COUNT = 99;

const DEFAULT_HREF_ATTRIBUTE = "data-inbox-favicon-default-href";
const DEFAULT_TYPE_ATTRIBUTE = "data-inbox-favicon-default-type";
const ICON_LINKS = 'link[rel~="icon"]';
const BADGE_TYPE = "image/png";
const BADGE_HEIGHT = 38;
const BADGE_RADIUS = 8;
const BADGE_PADDING = 10;
const BADGE_FONT = "700 34px system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
const BADGE_FILL = "#FFFFFF";
const BADGE_TEXT = "#141414";

export type InboxFaviconRenderer = (label: string) => Promise<string | null>;

export type InboxFaviconContext = Pick<
  CanvasRenderingContext2D,
  | "clearRect"
  | "drawImage"
  | "beginPath"
  | "roundRect"
  | "fill"
  | "fillText"
  | "measureText"
  | "fillStyle"
  | "font"
  | "textAlign"
  | "textBaseline"
>;

export const inboxFaviconLabel = (count: number): string | null => {
  if (!Number.isFinite(count) || count < 1) return null;
  return count > INBOX_FAVICON_MAX_COUNT
    ? `${INBOX_FAVICON_MAX_COUNT}+`
    : String(Math.floor(count));
};

export const paintInboxFavicon = (
  context: InboxFaviconContext,
  icon: CanvasImageSource,
  label: string,
): void => {
  context.clearRect(0, 0, INBOX_FAVICON_SIZE, INBOX_FAVICON_SIZE);
  context.drawImage(icon, 0, 0, INBOX_FAVICON_SIZE, INBOX_FAVICON_SIZE);
  context.font = BADGE_FONT;
  const textWidth = Math.ceil(context.measureText(label).width);
  const width = Math.min(
    INBOX_FAVICON_SIZE,
    Math.max(BADGE_HEIGHT, textWidth + BADGE_PADDING),
  );
  const left = INBOX_FAVICON_SIZE - width;
  const top = INBOX_FAVICON_SIZE - BADGE_HEIGHT;
  context.fillStyle = BADGE_FILL;
  context.beginPath();
  context.roundRect(left, top, width, BADGE_HEIGHT, BADGE_RADIUS);
  context.fill();
  context.fillStyle = BADGE_TEXT;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, left + width / 2, top + BADGE_HEIGHT / 2 + 1, width - 4);
};

let baseIcon: Promise<HTMLImageElement> | null = null;
let canvas: HTMLCanvasElement | null = null;

const loadBaseIcon = (): Promise<HTMLImageElement> => {
  baseIcon ??= new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => {
      baseIcon = null;
      reject(new Error("Inbox favicon base icon failed to load"));
    };
    image.src = INBOX_FAVICON_BASE_ICON;
  });
  return baseIcon;
};

export const renderInboxFavicon: InboxFaviconRenderer = async (label) => {
  const icon = await loadBaseIcon();
  canvas ??= document.createElement("canvas");
  canvas.width = INBOX_FAVICON_SIZE;
  canvas.height = INBOX_FAVICON_SIZE;
  const context = canvas.getContext("2d");
  if (!context) return null;
  paintInboxFavicon(context, icon, label);
  return canvas.toDataURL(BADGE_TYPE);
};

const iconLinks = (doc: Document): HTMLLinkElement[] =>
  Array.from(doc.querySelectorAll<HTMLLinkElement>(ICON_LINKS));

const writeAttribute = (link: HTMLLinkElement, name: string, value: string | null) => {
  if (!value) {
    link.removeAttribute(name);
    return;
  }
  if (link.getAttribute(name) !== value) link.setAttribute(name, value);
};

const rememberDefault = (link: HTMLLinkElement) => {
  if (link.hasAttribute(DEFAULT_HREF_ATTRIBUTE)) return;
  link.setAttribute(DEFAULT_HREF_ATTRIBUTE, link.getAttribute("href") ?? "");
  link.setAttribute(DEFAULT_TYPE_ATTRIBUTE, link.getAttribute("type") ?? "");
};

export const showInboxFavicon = (
  doc: Document,
  count: number,
  badgeHref: string | null,
): void => {
  for (const link of iconLinks(doc)) {
    rememberDefault(link);
    writeAttribute(link, "href", badgeHref ?? link.getAttribute(DEFAULT_HREF_ATTRIBUTE));
    writeAttribute(link, "type", badgeHref ? BADGE_TYPE : link.getAttribute(DEFAULT_TYPE_ATTRIBUTE));
    link.setAttribute(INBOX_FAVICON_COUNT_ATTRIBUTE, String(count));
  }
};

export const restoreDefaultFavicon = (doc: Document): void => {
  for (const link of iconLinks(doc)) {
    if (!link.hasAttribute(DEFAULT_HREF_ATTRIBUTE)) continue;
    writeAttribute(link, "href", link.getAttribute(DEFAULT_HREF_ATTRIBUTE));
    writeAttribute(link, "type", link.getAttribute(DEFAULT_TYPE_ATTRIBUTE));
    link.removeAttribute(DEFAULT_HREF_ATTRIBUTE);
    link.removeAttribute(DEFAULT_TYPE_ATTRIBUTE);
    link.removeAttribute(INBOX_FAVICON_COUNT_ATTRIBUTE);
  }
};

export const syncInboxFavicon = (
  doc: Document,
  count: number,
  render: InboxFaviconRenderer = renderInboxFavicon,
): (() => void) => {
  const label = inboxFaviconLabel(count);
  let current = true;
  if (label) {
    void render(label).then(
      (href) => {
        if (current) showInboxFavicon(doc, count, href);
      },
      () => {
        if (current) showInboxFavicon(doc, count, null);
      },
    );
  } else {
    showInboxFavicon(doc, 0, null);
  }
  return () => {
    current = false;
  };
};
