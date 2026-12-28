import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getFigmaAuthenticatedUser } from "@/app/api/figma/_lib";
import { getFigmaAccessToken, getFigmaConnection } from "@/lib/figma/connection";
import {
  normalizeFigmaCacheKeyUrl,
  parseFigmaDisplayTitle,
} from "@/lib/figma/figmaCard";
import { FIGMA_API_BASE_URL } from "@/lib/figma/paths";
import { getFigmaOAuthConfig } from "@/lib/figma/oauth";
import { getRedis } from "@/lib/redis";
import type { UserId } from "@/lib/ids";

const PREVIEW_CACHE_CONTROL = "private, max-age=900, stale-while-revalidate=3600";
const NO_STORE_CACHE_CONTROL = "private, no-store";
const PREVIEW_CACHE_PREFIX = "figma:preview:v1:";
const PREVIEW_CACHE_TTL_SECONDS = 900;
const PREVIEW_CACHE_TIMEOUT_MS = 750;
const UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_OEMBED_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SUMMARY_BYTES = 256 * 1024;
const MAX_NODES_BYTES = 512 * 1024;
const MAX_IMAGES_BYTES = 256 * 1024;
const MAX_PREVIEW_IMAGES = 2;
const NODE_PREVIEW_IMAGES = 1;
const PREVIEW_NODE_TYPES = new Set([
  "FRAME",
  "SECTION",
  "COMPONENT",
  "COMPONENT_SET",
]);

type FigmaPreviewImage = { name: string; url: string };

type FigmaPreviewPayload = {
  canConnectFigma?: boolean;
  height?: number;
  previewImages?: FigmaPreviewImage[];
  previewUnavailable?: boolean;
  thumbnailUrl?: string;
  title: string;
  width?: number;
};

type FigmaOembed = {
  thumbnailUrl: string;
  title: string;
  width: number;
  height: number;
};

type FigmaTarget = {
  fileKey: string;
  nodeId: string | null;
};

type PreviewNode = { id: string; name: string };

const parseFigmaUrl = (value: string | null) => {
  if (!value) return null;

  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      (hostname !== "figma.com" && !hostname.endsWith(".figma.com"))
    ) {
      return null;
    }

    return url;
  } catch {
    return null;
  }
};

const parseFigmaTarget = (url: URL): FigmaTarget | null => {
  const match = url.pathname.match(
    /^\/(?:design|file|proto|board)\/([A-Za-z0-9]{22,128})(?:\/|$)/,
  );
  if (!match) return null;

  const rawNodeId = url.searchParams.get("node-id");
  if (rawNodeId === null) return { fileKey: match[1], nodeId: null };
  if (!/^\d{1,10}[:-]\d{1,10}$/.test(rawNodeId)) return null;

  return { fileKey: match[1], nodeId: rawNodeId.replace("-", ":") };
};

const readJson = async (response: Response, maxBytes: number) => {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > maxBytes || !response.body) {
    await response.body?.cancel();
    throw new Error("Figma returned an invalid preview");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      throw new Error("Figma returned an invalid preview");
    }
    chunks.push(value);
  }

  const body = new Uint8Array(bytes);
  let offset = 0;
  chunks.forEach((chunk) => {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  });
  return JSON.parse(new TextDecoder().decode(body));
};

const fetchJson = async (
  url: URL,
  maxBytes: number,
  token?: string,
): Promise<unknown> => {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("Figma preview is unavailable");
  return readJson(response, maxBytes);
};

const isHttpsUrl = (value: unknown): value is string => {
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

const getOembed = async (figmaUrl: URL): Promise<FigmaOembed> => {
  const oEmbedUrl = new URL("https://www.figma.com/api/oembed");
  oEmbedUrl.searchParams.set("url", figmaUrl.toString());
  const data = (await fetchJson(oEmbedUrl, MAX_OEMBED_BYTES)) as Record<
    string,
    unknown
  >;

  if (
    !isHttpsUrl(data.thumbnail_url) ||
    typeof data.title !== "string" ||
    typeof data.width !== "number" ||
    typeof data.height !== "number"
  ) {
    throw new Error("Figma returned an invalid preview");
  }

  return {
    thumbnailUrl: data.thumbnail_url,
    title: data.title,
    width: data.width,
    height: data.height,
  };
};

const getNodeTitle = async (
  target: FigmaTarget,
  nodeId: string,
  token: string,
): Promise<string | undefined> => {
  const nodesUrl = new URL(
    `${FIGMA_API_BASE_URL}/files/${encodeURIComponent(target.fileKey)}/nodes`,
  );
  nodesUrl.searchParams.set("ids", nodeId);
  nodesUrl.searchParams.set("depth", "1");
  const data = (await fetchJson(nodesUrl, MAX_NODES_BYTES, token)) as {
    nodes?: Record<string, { document?: { name?: unknown } }>;
  };
  const name = data.nodes?.[nodeId]?.document?.name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
};

const getFileSummary = async (
  target: FigmaTarget,
  token: string,
): Promise<{ title?: string; thumbnailUrl?: string }> => {
  const summaryUrl = new URL(
    `${FIGMA_API_BASE_URL}/files/${encodeURIComponent(target.fileKey)}`,
  );
  summaryUrl.searchParams.set("depth", "1");
  const data = (await fetchJson(summaryUrl, MAX_SUMMARY_BYTES, token)) as {
    name?: unknown;
    thumbnailUrl?: unknown;
  };
  return {
    title:
      typeof data.name === "string" && data.name.trim()
        ? data.name.trim()
        : undefined,
    thumbnailUrl: isHttpsUrl(data.thumbnailUrl) ? data.thumbnailUrl : undefined,
  };
};

const collectPreviewNodes = (
  document: unknown,
  limit: number,
): PreviewNode[] => {
  const found: PreviewNode[] = [];

  const visit = (node: unknown, depth: number) => {
    if (found.length >= limit || depth > 2) return;
    if (!node || typeof node !== "object") return;

    const record = node as Record<string, unknown>;
    const type = record.type;
    const id = record.id;
    if (
      typeof type === "string" &&
      PREVIEW_NODE_TYPES.has(type) &&
      typeof id === "string" &&
      /^\d{1,10}:\d{1,10}$/.test(id)
    ) {
      found.push({
        id,
        name: typeof record.name === "string" ? record.name : "Figma frame",
      });
      return;
    }

    const children = Array.isArray(record.children) ? record.children : [];
    children.forEach((child) => visit(child, depth + 1));
  };

  visit(document, 0);
  return found.slice(0, limit);
};

const getFileTree = async (
  target: FigmaTarget,
  token: string,
): Promise<PreviewNode[]> => {
  const fileUrl = new URL(
    `${FIGMA_API_BASE_URL}/files/${encodeURIComponent(target.fileKey)}`,
  );
  fileUrl.searchParams.set("depth", "2");
  const file = (await fetchJson(fileUrl, MAX_FILE_BYTES, token)) as {
    document?: { children?: unknown };
  };
  const firstPage = Array.isArray(file.document?.children)
    ? file.document.children[0]
    : null;
  return collectPreviewNodes(firstPage, MAX_PREVIEW_IMAGES);
};

const getRenderedImages = async (
  target: FigmaTarget,
  nodes: PreviewNode[],
  token: string,
): Promise<FigmaPreviewImage[]> => {
  if (nodes.length === 0) return [];

  const imagesUrl = new URL(
    `${FIGMA_API_BASE_URL}/images/${encodeURIComponent(target.fileKey)}`,
  );
  imagesUrl.searchParams.set("ids", nodes.map(({ id }) => id).join(","));
  imagesUrl.searchParams.set("format", "jpg");
  imagesUrl.searchParams.set("scale", "0.5");
  const rendered = (await fetchJson(imagesUrl, MAX_IMAGES_BYTES, token)) as {
    images?: unknown;
  };
  const images =
    rendered.images && typeof rendered.images === "object"
      ? (rendered.images as Record<string, unknown>)
      : {};

  return nodes.flatMap(({ id, name }) =>
    isHttpsUrl(images[id]) ? [{ url: images[id], name }] : [],
  );
};

const withCacheDeadline = <T>(promise: Promise<T>): Promise<T | null> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), PREVIEW_CACHE_TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });

const previewCacheKey = (
  userId: UserId | number,
  figmaUserId: string | null,
  token: string,
  figmaUrl: string,
) =>
  `${PREVIEW_CACHE_PREFIX}${createHash("sha256")
    .update(
      [
        userId,
        figmaUserId ?? "none",
        createHash("sha256").update(token).digest("hex"),
        normalizeFigmaCacheKeyUrl(figmaUrl),
      ].join(":"),
    )
    .digest("hex")}`;

const isPreviewPayload = (value: unknown): value is FigmaPreviewPayload => {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (typeof record.title !== "string") return false;
  if (
    record.previewImages !== undefined &&
    !Array.isArray(record.previewImages)
  ) {
    return false;
  }
  return true;
};

const readPreviewCache = async (
  cacheKey: string,
): Promise<FigmaPreviewPayload | null> => {
  try {
    const redis = await withCacheDeadline(getRedis());
    if (!redis) return null;
    const raw = await withCacheDeadline(redis.get(cacheKey));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isPreviewPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const writePreviewCache = async (
  cacheKey: string,
  preview: FigmaPreviewPayload,
) => {
  try {
    const redis = await withCacheDeadline(getRedis());
    if (!redis) return;
    await withCacheDeadline(
      redis.set(
        cacheKey,
        JSON.stringify(preview),
        "EX",
        PREVIEW_CACHE_TTL_SECONDS,
      ),
    );
  } catch (error) {
    console.warn("[figma/oembed] Could not write preview cache", error instanceof Error ? error.name : "unknown");
  }
};

function previewResponse(body: unknown, cacheControl: string) {
  return NextResponse.json(body, {
    headers: {
      "Cache-Control": cacheControl,
      Vary: "Cookie",
    },
  });
}

export async function GET(request: NextRequest) {
  const principal = await getFigmaAuthenticatedUser(request);
  if (principal.status === "unauthorized") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const figmaUrl = parseFigmaUrl(request.nextUrl.searchParams.get("url"));
  if (!figmaUrl) {
    return NextResponse.json(
      { error: "A valid figma.com URL is required" },
      { status: 400 },
    );
  }

  const fallbackTitle = parseFigmaDisplayTitle(figmaUrl.toString());

  if (principal.status !== "allowed" || !getFigmaOAuthConfig()) {
    return previewResponse(
      { title: fallbackTitle, previewUnavailable: true },
      NO_STORE_CACHE_CONTROL,
    );
  }

  let token: string | null | undefined;
  let degraded = false;
  try {
    token = await getFigmaAccessToken(principal.userId as UserId);
  } catch {
    degraded = true;
  }

  if (token === null) {
    const fallback = await getOembed(figmaUrl).catch((error: unknown) => {
      console.warn("[figma/oembed] Could not load oEmbed fallback", error instanceof Error ? error.name : "unknown");
      return null;
    });
    return previewResponse(
      {
        title: fallback?.title ?? fallbackTitle,
        canConnectFigma: true,
        ...(fallback
          ? {
              thumbnailUrl: fallback.thumbnailUrl,
              width: fallback.width,
              height: fallback.height,
            }
          : { previewUnavailable: true }),
      },
      PREVIEW_CACHE_CONTROL,
    );
  }

  let cacheKey: string | null = null;
  if (token) {
    const connection = await getFigmaConnection(principal.userId as UserId).catch((error: unknown) => {
      console.warn("[figma/oembed] Could not load Figma connection", error instanceof Error ? error.name : "unknown");
      return null;
    });
    cacheKey = previewCacheKey(
      principal.userId,
      connection?.figmaUserId ?? null,
      token,
      figmaUrl.toString(),
    );
    const cached = await readPreviewCache(cacheKey);
    if (cached) return previewResponse(cached, PREVIEW_CACHE_CONTROL);
  }

  const target = parseFigmaTarget(figmaUrl);
  const oembedPromise = getOembed(figmaUrl).catch((error: unknown) => {
    console.warn("[figma/oembed] Could not load oEmbed preview", error instanceof Error ? error.name : "unknown");
    return null;
  });
  if (!target) {
    const fallback = await oembedPromise;
    return fallback
      ? previewResponse(fallback, degraded ? NO_STORE_CACHE_CONTROL : PREVIEW_CACHE_CONTROL)
      : NextResponse.json(
          { error: "Figma preview is unavailable" },
          { status: 502 },
        );
  }

  let title: string | undefined;
  let fileThumbnailUrl: string | undefined;
  let previewImages: FigmaPreviewImage[] = [];

  if (token) {
    if (target.nodeId) {
      const nodeId = target.nodeId;
      const [nodeTitle, images] = await Promise.all([
        getNodeTitle(target, nodeId, token).catch((error: unknown) => {
          console.warn("[figma/oembed] Could not load node title", error instanceof Error ? error.name : "unknown");
          return undefined;
        }),
        getRenderedImages(
          target,
          [{ id: nodeId, name: "Figma frame" }],
          token,
        ).catch((error: unknown) => {
          console.warn("[figma/oembed] Could not render node image", error instanceof Error ? error.name : "unknown");
          return [] as FigmaPreviewImage[];
        }),
      ]);
      title = nodeTitle;
      previewImages = images.map((image) => ({
        url: image.url,
        name: nodeTitle ?? image.name,
      }));
    } else {
      const [nodes, summary] = await Promise.all([
        getFileTree(target, token).catch((error: unknown) => {
          console.warn("[figma/oembed] Could not load file tree", error instanceof Error ? error.name : "unknown");
          return [] as PreviewNode[];
        }),
        getFileSummary(target, token).catch((error: unknown): { title?: string; thumbnailUrl?: string } => {
          console.warn("[figma/oembed] Could not load file summary", error instanceof Error ? error.name : "unknown");
          return {};
        }),
      ]);
      title = summary.title;
      fileThumbnailUrl = summary.thumbnailUrl;
      previewImages = nodes.length
        ? await getRenderedImages(target, nodes, token).catch((error: unknown) => {
            console.warn("[figma/oembed] Could not render file images", error instanceof Error ? error.name : "unknown");
            return [] as FigmaPreviewImage[];
          })
        : [];
    }
  } else {
    degraded = true;
  }

  const fallback = await oembedPromise;
  const preview: FigmaPreviewPayload = {
    title: title ?? fallback?.title ?? fallbackTitle,
    previewImages,
    thumbnailUrl:
      previewImages[0]?.url ??
      fallback?.thumbnailUrl ??
      fileThumbnailUrl ??
      "",
    ...(fallback ? { width: fallback.width, height: fallback.height } : {}),
  };

  if (previewImages.length === 0 && !preview.thumbnailUrl) {
    return previewResponse(
      { ...preview, previewUnavailable: true },
      NO_STORE_CACHE_CONTROL,
    );
  }

  const cacheControl = degraded
    ? NO_STORE_CACHE_CONTROL
    : PREVIEW_CACHE_CONTROL;
  if (!degraded && cacheKey) await writePreviewCache(cacheKey, preview);
  return previewResponse(preview, cacheControl);
}
