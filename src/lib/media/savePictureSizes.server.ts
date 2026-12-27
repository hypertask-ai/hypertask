import { getHypertasksStoragePublicUrl, parseHypertasksStorageKeyFromUrl } from "@/lib/storage/hypertasksS3";
import { shownPictureSize, type PictureSize } from "./pictureSizeFromBytes";

const FIRST_BYTES = 128 * 1024;
const READ_TIMEOUT_MS = 1500;
const MAX_PICTURES = 20;
const IMAGE_TAG = /<img\b[^>]*>/gi;
const SOURCE = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const HAS_SIZE = /\s(?:width|height)\s*=/i;

async function firstBytes(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (reader && length < FIRST_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
  }
  await reader?.cancel();
  return Buffer.concat(chunks);
}

async function storedPictureSize(url: string): Promise<PictureSize | null> {
  const key = parseHypertasksStorageKeyFromUrl(url);
  if (!key) return null;
  try {
    const response = await fetch(getHypertasksStoragePublicUrl(key), {
      headers: { Range: `bytes=0-${FIRST_BYTES - 1}` },
      redirect: "error",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return shownPictureSize(await firstBytes(response));
  } catch {
    return null;
  }
}

export async function savePictureSizes(html: string): Promise<string> {
  const sources = new Map<string, string>();
  for (const [tag] of html.matchAll(IMAGE_TAG)) {
    const source = SOURCE.exec(tag);
    if (source && !HAS_SIZE.test(tag) && sources.size < MAX_PICTURES) {
      sources.set(tag, (source[1] ?? source[2]).replaceAll("&amp;", "&"));
    }
  }
  if (!sources.size) return html;
  const sizes = new Map(await Promise.all([...sources].map(async ([tag, url]) => [tag, await storedPictureSize(url)] as const)));
  return html.replace(IMAGE_TAG, (tag) => {
    const size = sizes.get(tag);
    return size ? tag.replace(/^<img/i, `<img width="${size.width}" height="${size.height}"`) : tag;
  });
}
