import { FIGMA_OEMBED_PATH } from "@/lib/figma/paths";

export type FigmaPreviewImage = { name: string; url: string };

export type FigmaPreviewData = {
  canConnectFigma?: boolean;
  height?: number;
  previewImages?: FigmaPreviewImage[];
  previewUnavailable?: boolean;
  thumbnailUrl?: string;
  title?: string;
  width?: number;
};

export type FigmaPreviewScope = {
  accountId: number | null;
  connectionVersion: string;
};

export const FIGMA_PREVIEW_FALLBACK_TITLE = "Figma design";
export const FIGMA_PREVIEW_CACHE_TTL_MS = 10 * 60 * 1000;
export const FIGMA_PREVIEW_MAX_IMAGES = 2;

const MAX_CACHED_PREVIEWS = 200;
const FIGMA_HOST = "figma.com";
const DESIGN_PATH =
  /^\/(?:design|file|proto|board)\/([A-Za-z0-9]{22,128})(?:\/([^/]+))?\/?$/;
const NODE_ID_PATTERN = /^\d{1,10}[:-]\d{1,10}$/;
const IFRAME_SRC_PATTERN =
  /<iframe\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1[^>]*>(?:<\/iframe>)?/gi;
const HREF_ATTR_PATTERN = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const STANDALONE_LINK_BLOCK_PATTERN =
  /<(p|li|h[1-6]|div)\b[^>]*>\s*(<a\b[^>]*>(?:[^<]|<(?!\/?a\b))*<\/a>)\s*<\/\1>/gi;

const isFigmaHostname = (hostname: string) =>
  hostname === FIGMA_HOST || hostname.endsWith(`.${FIGMA_HOST}`);

export const parseHttpsFigmaUrl = (value: string): URL | null => {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !isFigmaHostname(url.hostname.toLowerCase())
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
};

export const isSecureUrl = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" && !url.username && !url.password && !url.port
    );
  } catch {
    return false;
  }
};

export const extractFigmaUrlFromEmbedSrc = (src: string): string | null => {
  const url = parseHttpsFigmaUrl(src);
  if (!url) return null;

  if (url.pathname !== "/embed") return url.toString();

  const target = url.searchParams.get("url");
  if (!target) return null;
  const targetUrl = parseHttpsFigmaUrl(target);
  return targetUrl ? targetUrl.toString() : null;
};

export const parseFigmaDisplayTitle = (figmaUrl: string): string => {
  const url = parseHttpsFigmaUrl(figmaUrl);
  if (!url) return FIGMA_PREVIEW_FALLBACK_TITLE;

  const slug = url.pathname.match(DESIGN_PATH)?.[2];
  if (!slug) return FIGMA_PREVIEW_FALLBACK_TITLE;

  try {
    const title = decodeURIComponent(slug).replace(/-/g, " ").trim();
    return title || FIGMA_PREVIEW_FALLBACK_TITLE;
  } catch {
    return FIGMA_PREVIEW_FALLBACK_TITLE;
  }
};

export const normalizeFigmaCacheKeyUrl = (figmaUrl: string): string => {
  const url = parseHttpsFigmaUrl(figmaUrl);
  if (!url) return figmaUrl;

  const match = url.pathname.match(
    /^\/(design|file|proto|board)\/([A-Za-z0-9]{22,128})/,
  );
  if (!match) return `${url.origin}${url.pathname}`;

  const normalized = new URL(`${url.origin}/${match[1]}/${match[2]}`);
  const nodeId = url.searchParams.get("node-id");
  if (nodeId && NODE_ID_PATTERN.test(nodeId)) {
    normalized.searchParams.set("node-id", nodeId);
  }
  return normalized.toString();
};

export const buildFigmaEmbedSrc = (figmaUrl: string): string => {
  const embedUrl = new URL("https://www.figma.com/embed");
  embedUrl.searchParams.set("embed_host", "hypertask");
  embedUrl.searchParams.set(
    "embed_origin",
    typeof window === "undefined"
      ? "https://app.hypertask.ai"
      : window.location.origin,
  );
  embedUrl.searchParams.set("url", figmaUrl);

  const title = parseFigmaDisplayTitle(figmaUrl);
  if (title !== FIGMA_PREVIEW_FALLBACK_TITLE) {
    embedUrl.searchParams.set("embed_title", title.replace(/\s/g, ""));
  }
  return embedUrl.toString();
};

const escapeAttribute = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
};

const decodeHtmlEntities = (value: string) =>
  value.replace(/&(?:amp|lt|gt|quot|#39|#x27);/gi, (entity) => {
    const decoded = HTML_ENTITIES[entity.toLowerCase()];
    return decoded ?? entity;
  });

export const replaceFigmaEmbedsWithPlaceholders = (
  html: string,
  options: { standaloneLinks?: boolean } = {},
): string => {
  if (!html.toLowerCase().includes("figma")) return html;

  const replaced = html.replace(
    IFRAME_SRC_PATTERN,
    (match, _quote: string, src: string) => {
      const figmaUrl = extractFigmaUrlFromEmbedSrc(decodeHtmlEntities(src));
      if (!figmaUrl) return match;
      return `<div data-figma-card-url="${escapeAttribute(figmaUrl)}"></div>`;
    },
  );
  return options.standaloneLinks
    ? replaceStandaloneFigmaFileLinksWithPlaceholders(replaced)
    : replaced;
};

const extractFigmaUrlFromAnchor = (anchor: string): string | null => {
  const match = HREF_ATTR_PATTERN.exec(anchor);
  const href = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!href) return null;
  return extractFigmaUrlFromEmbedSrc(decodeHtmlEntities(href));
};

const stripTrailingEmptyParagraphs = (value: string): string => {
  const lower = value.toLowerCase();
  let end = lower.length;
  const trimEnd = (from: number) => {
    let index = from;
    while (index > 0 && /\s/.test(lower.charAt(index - 1))) index -= 1;
    return index;
  };
  for (;;) {
    let cursor = end;
    if (cursor < 4 || !lower.startsWith("</p>", cursor - 4)) break;
    cursor = trimEnd(cursor - 4);
    if (lower.charAt(cursor - 1) !== ">") break;
    cursor -= 1;
    if (lower.charAt(cursor - 1) === "/") cursor -= 1;
    cursor = trimEnd(cursor);
    if (cursor < 3 || !lower.startsWith("<br", cursor - 3)) break;
    cursor = trimEnd(cursor - 3);
    if (cursor < 3 || !lower.startsWith("<p>", cursor - 3)) break;
    end = cursor - 3;
  }
  return value.slice(0, end);
};

const isSingleAnchor = (value: string): boolean => {
  const stripped = stripTrailingEmptyParagraphs(value).toLowerCase();
  if (!stripped.startsWith("<a") || !stripped.endsWith("</a>")) return false;
  if (/[a-z0-9_]/.test(stripped.charAt(2))) return false;
  const openEnd = stripped.indexOf(">");
  if (openEnd === -1) return false;
  const content = stripped.slice(openEnd + 1, -4);
  return !content.includes("</a") && !/<a(?![a-z0-9_])/.test(content);
};

export const replaceStandaloneFigmaFileLinksWithPlaceholders = (
  html: string,
): string => {
  if (!html.toLowerCase().includes("figma")) return html;

  const replaced = html.replace(
    STANDALONE_LINK_BLOCK_PATTERN,
    (match, tag: string, anchor: string) => {
      const figmaUrl = extractFigmaUrlFromAnchor(anchor), card = `<div data-figma-card-url="${escapeAttribute(figmaUrl ?? "")}"></div>`;
      return figmaUrl ? (tag.toLowerCase() === "li" ? match.replace(anchor, () => card) : card) : match;
    },
  );
  const trimmed = replaced.trim();
  if (!isSingleAnchor(trimmed)) return replaced;
  const figmaUrl = extractFigmaUrlFromAnchor(trimmed);
  return figmaUrl
    ? `<div data-figma-card-url="${escapeAttribute(figmaUrl)}"></div>`
    : replaced;
};

const figmaPreviewCacheKey = (
  { accountId, connectionVersion }: FigmaPreviewScope,
  figmaUrl: string,
) =>
  `${accountId ?? "unknown"}:${connectionVersion}:${normalizeFigmaCacheKeyUrl(figmaUrl)}`;

type ResolvedPreview = { data: FigmaPreviewData; expiresAt: number };

const resolvedPreviews: Record<string, ResolvedPreview> = Object.create(null);
const pendingPreviews: Record<string, Promise<FigmaPreviewData>> =
  Object.create(null);

const rememberPreview = (cacheKey: string, data: FigmaPreviewData) => {
  const keys = Object.keys(resolvedPreviews);
  if (keys.length >= MAX_CACHED_PREVIEWS) {
    const oldest = keys[0];
    if (oldest !== undefined) Reflect.deleteProperty(resolvedPreviews, oldest);
  }
  resolvedPreviews[cacheKey] = {
    data,
    expiresAt: Date.now() + FIGMA_PREVIEW_CACHE_TTL_MS,
  };
};

export const loadFigmaPreview = (
  figmaUrl: string,
  scope: FigmaPreviewScope,
  readScope: () => FigmaPreviewScope = () => scope,
): Promise<FigmaPreviewData> => {
  const cacheKey = figmaPreviewCacheKey(scope, figmaUrl);
  const cached = resolvedPreviews[cacheKey];
  if (cached && cached.expiresAt > Date.now()) {
    return Promise.resolve(cached.data);
  }

  const pending = pendingPreviews[cacheKey];
  if (pending) return pending;

  const request = fetch(
    `${FIGMA_OEMBED_PATH}?url=${encodeURIComponent(normalizeFigmaCacheKeyUrl(figmaUrl))}`,
  ).then(async (response) => {
    if (!response.ok) throw new Error("Figma preview unavailable");

    const data = (await response.json()) as FigmaPreviewData;
    const current = readScope();
    if (
      current.accountId !== scope.accountId ||
      current.connectionVersion !== scope.connectionVersion
    ) {
      throw new Error("Figma authorization changed");
    }

    rememberPreview(cacheKey, data);
    return data;
  });

  const settled = request.finally(() => {
    if (pendingPreviews[cacheKey] === settled) {
      Reflect.deleteProperty(pendingPreviews, cacheKey);
    }
  });
  pendingPreviews[cacheKey] = settled;
  return settled;
};
