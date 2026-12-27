import { parse } from "node-html-parser";
import { isImageUrl } from "@/lib/media/isImageUrl";
import { isBrowserRenderableImage } from "@/lib/media/browserRenderableImage";
import type { PictureSize } from "@/lib/media/pictureSizeFromBytes";
import { sanitizeRichHtml } from "@/utils/helperFunctions/sanitizeRichHtml";
import { escapeHtml } from "@/utils/helperFunctions/escapeHtml";

export interface AgentImageAttachment {
  url: string;
  fileName?: string | null;
  mimeType?: string | null;
  size?: PictureSize | null;
}

export interface InlineAgentImageOptions {
  enabled: boolean;
  inlineImages?: boolean;
  instructions?: string;
  attachments?: AgentImageAttachment[];
}

export function imageEmbeddingOptOut(text: string): boolean {
  return /\b(?:attachments?|links?)[\s-]+only\b|\bonly\s+(?:attach|link)\b|\b(?:do\s+not|don['’]t|never)\s+(?:embed|inline)\b|\bas\s+(?:an?\s+)?attachment\b|\bjust\s+(?:attach|link)\b|\bnot\s+inline\b|\battach\s+it\s+as\s+a\s+file\b/i.test(parse(text).textContent);
}

export function inlineAgentImages(html: string, options: InlineAgentImageOptions): string {
  if (!options.enabled || options.inlineImages === false || imageEmbeddingOptOut(options.instructions ?? "")) return html;

  const root = parse(html);
  const seen = new Set(root.querySelectorAll("img").map((node) => node.getAttribute("src")));
  const candidates: AgentImageAttachment[] = [...(options.attachments ?? [])];
  for (const anchor of root.querySelectorAll("a")) {
    const url = anchor.getAttribute("href");
    if (url && isImageUrl(url)) candidates.push({ url });
  }
  const text = parse(html.replace(/<[^>]*>/g, " ")).textContent;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const url = match[0].replace(/[.,;!?)\]}]+$/, "");
    if (isImageUrl(url)) candidates.push({ url });
  }

  const nonImages = new Set((options.attachments ?? [])
    .filter((file) => !isBrowserRenderableImage(file.mimeType, file.fileName ?? file.url))
    .map((file) => file.url));
  let images = "";
  for (const candidate of candidates) {
    if (seen.has(candidate.url) || nonImages.has(candidate.url) || !isBrowserRenderableImage(candidate.mimeType, candidate.fileName ?? candidate.url)) continue;
    let url: URL;
    try {
      url = new URL(candidate.url);
    } catch {
      continue;
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
    const size = candidate.size ? ` width="${candidate.size.width}" height="${candidate.size.height}"` : "";
    const image = sanitizeRichHtml(`<img${size} src="${escapeHtml(candidate.url)}" alt="${escapeHtml(candidate.fileName ?? "")}">`);
    if (!image) continue;
    seen.add(candidate.url);
    images += `<p>${image}</p>`;
  }
  return html + images;
}

const CREATION_URL_RE = /https?:\/\/[^\s<>"']+/gi;
const CREATION_IMG_SRC_RE = /<img\b[^>]*\bsrc\s*=\s*("([^"]*)"|'([^']*)')/gi;

export function creationScreenshotCandidates(
  files: { url?: string | null; fileName?: string | null; mimeType?: string | null }[] | undefined,
  text?: string,
  mediaHtml?: string[],
): AgentImageAttachment[] {
  const candidates: AgentImageAttachment[] = [];
  const seen = new Set<string>();
  const push = (file: { url?: string | null; fileName?: string | null; mimeType?: string | null }) => {
    const url = file.url?.trim();
    if (!url || seen.has(url)) return;
    seen.add(url);
    candidates.push({ url, fileName: file.fileName, mimeType: file.mimeType });
  };
  for (const html of mediaHtml ?? []) {
    for (const match of html.matchAll(CREATION_IMG_SRC_RE)) {
      push({ url: (match[2] ?? match[3] ?? "").replaceAll("&amp;", "&") });
    }
  }
  for (const file of files ?? []) push(file);
  for (const match of (text ?? "").matchAll(CREATION_URL_RE)) {
    push({ url: match[0].replace(/[.,;!?)\]}]+$/, "") });
  }
  return candidates;
}

export function creationScreenshotAttachments(
  files: { url?: string | null; source?: string | null; fileName?: string | null; name?: string | null; mimeType?: string | null; type?: string | null }[] | undefined,
): AgentImageAttachment[] {
  return creationScreenshotCandidates(
    (files ?? []).map((file) => ({
      url: file.source ?? file.url,
      fileName: file.name ?? file.fileName,
      mimeType: file.type ?? file.mimeType,
    })),
  ).filter((file) => isBrowserRenderableImage(file.mimeType, file.fileName ?? file.url));
}

export function guaranteeCreationScreenshots(
  html: string,
  options: { instructions?: string; attachments?: AgentImageAttachment[] },
): string {
  return inlineAgentImages(html, {
    enabled: true,
    instructions: options.instructions,
    attachments: options.attachments,
  });
}
