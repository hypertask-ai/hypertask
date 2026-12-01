export const INBOX_FAVICON_COUNT_ATTRIBUTE = "data-inbox-favicon-count";
export const INBOX_FAVICON_SIZE = 64;

const DEFAULT_HREF = "data-inbox-favicon-default-href";
const DEFAULT_TYPE = "data-inbox-favicon-default-type";
const BADGE_TYPE = "image/png";
const BADGE_HEIGHT = 38;

export type InboxFaviconRenderer = (label: string) => Promise<string | null>;

export const inboxFaviconLabel = (count: number): string | null => {
  if (!Number.isFinite(count) || count < 1) return null;
  return count > 99 ? "99+" : String(Math.floor(count));
};

export const paintInboxFavicon = (context: CanvasRenderingContext2D, icon: CanvasImageSource, label: string): void => {
  const size = INBOX_FAVICON_SIZE;
  context.clearRect(0, 0, size, size);
  context.drawImage(icon, 0, 0, size, size);
  context.font = "700 34px system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
  const width = Math.min(size, Math.max(BADGE_HEIGHT, Math.ceil(context.measureText(label).width) + 10));
  const left = size - width;
  const top = size - BADGE_HEIGHT;
  context.fillStyle = "#FFFFFF";
  context.beginPath();
  context.roundRect(left, top, width, BADGE_HEIGHT, 8);
  context.fill();
  context.fillStyle = "#141414";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, left + width / 2, top + BADGE_HEIGHT / 2 + 1, width - 4);
};

let baseIcon: Promise<HTMLImageElement> | null = null;

const loadBaseIcon = (): Promise<HTMLImageElement> =>
  (baseIcon ??= new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => {
      baseIcon = null;
      reject(new Error("Inbox favicon base icon failed to load"));
    };
    image.src = "/icon-192x192.png";
  }));

export const renderInboxFavicon: InboxFaviconRenderer = async (label) => {
  const icon = await loadBaseIcon();
  const canvas = document.createElement("canvas");
  canvas.width = INBOX_FAVICON_SIZE;
  canvas.height = INBOX_FAVICON_SIZE;
  const context = canvas.getContext("2d");
  if (!context) return null;
  paintInboxFavicon(context, icon, label);
  return canvas.toDataURL(BADGE_TYPE);
};

const iconLinks = (doc: Document) => Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));

const setOrRemove = (link: HTMLLinkElement, name: string, value: string | null) => {
  if (!value) link.removeAttribute(name);
  else if (link.getAttribute(name) !== value) link.setAttribute(name, value);
};

export const showInboxFavicon = (doc: Document, count: number, badgeHref: string | null): void => {
  for (const link of iconLinks(doc)) {
    if (!link.hasAttribute(DEFAULT_HREF)) {
      link.setAttribute(DEFAULT_HREF, link.getAttribute("href") ?? "");
      link.setAttribute(DEFAULT_TYPE, link.getAttribute("type") ?? "");
    }
    setOrRemove(link, "href", badgeHref ?? link.getAttribute(DEFAULT_HREF));
    setOrRemove(link, "type", badgeHref ? BADGE_TYPE : link.getAttribute(DEFAULT_TYPE));
    link.setAttribute(INBOX_FAVICON_COUNT_ATTRIBUTE, String(count));
  }
};

export const restoreDefaultFavicon = (doc: Document): void => {
  for (const link of iconLinks(doc)) {
    if (!link.hasAttribute(DEFAULT_HREF)) continue;
    setOrRemove(link, "href", link.getAttribute(DEFAULT_HREF));
    setOrRemove(link, "type", link.getAttribute(DEFAULT_TYPE));
    for (const name of [DEFAULT_HREF, DEFAULT_TYPE, INBOX_FAVICON_COUNT_ATTRIBUTE]) link.removeAttribute(name);
  }
};

export const syncInboxFavicon = (
  doc: Document,
  count: number,
  render: InboxFaviconRenderer = renderInboxFavicon,
): (() => void) => {
  const label = inboxFaviconLabel(count);
  let current = true;
  const show = (href: string | null) => {
    if (current) showInboxFavicon(doc, count, href);
  };
  if (label) void render(label).then(show, () => show(null));
  else showInboxFavicon(doc, 0, null);
  return () => {
    current = false;
  };
};
