import { isBrowserRenderableImage } from "@/lib/media/browserRenderableImage";
import { getFileTypeFromUrl, IMAGE_FALLBACK_MIME } from "@/utils/helperFunctions/getFileTypeFromUrl";
import { normalizeImageSource } from "@/utils/helperFunctions/normalizeImageSource";
import { imageBox } from "./mediaBox";

const PARAGRAPH = /(<p(?:\s[^>]*)?>)([\s\S]*?)(<\/p>)/gi;
const TYPED_SPAN_OR_IMAGE = /<span\b[^>]*\sdata-type=[^>]*>[\s\S]*?<\/span>|<img\b[^>]*>/gi;
const EDITOR_LINE = '<img class="ProseMirror-separator" alt="" style="display:inline;border:none;margin:0;width:0;height:0">';
const EDITOR_LAST_LINE = `${EDITOR_LINE}<br class="ProseMirror-trailingBreak">`;

const attribute = (tag: string, name: string) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return (match?.[1] ?? match?.[2] ?? "").replace(/"/g, "&quot;");
};

const FLOAT_CLASS: Record<string, string> = { left: " float-left", right: " float-right" };
const ALIGN_CLASS: Record<string, string> = { center: " justify-center", end: " justify-end" };

function editorImage(tag: string): string | null {
  const src = attribute(tag, "src");
  if (!src || src.startsWith("data:")) return null;
  if (!isBrowserRenderableImage(getFileTypeFromUrl(src, IMAGE_FALLBACK_MIME), src)) return null;
  const { width, height, style } = imageBox(attribute(tag, "width"), attribute(tag, "height"));
  const layout = `${FLOAT_CLASS[attribute(tag, "dataFloat")] ?? ""}${ALIGN_CLASS[attribute(tag, "dataAlign")] ?? ""}`;
  const size = `${width ? ` width="${width}"` : ""}${height ? ` height="${height}"` : ""}`;
  const css = `width:${style.width};height:${style.height};max-height:${style.maxHeight};object-fit:${style.objectFit}`;
  return `<span class="react-renderer node-resizableMedia"><span class="not-prose flex relative w-full my-2${layout}">` +
    `<span class="w-fit flex relative"><img class="rounded-[4px]" src="${normalizeImageSource(src)}" alt="${attribute(tag, "alt") || src}"${size} style="${css}"></span></span></span>`;
}

export function drawImagesLikeEditor(html: string): string {
  if (!/<img\b/i.test(html)) return html;
  return html.replace(PARAGRAPH, (_paragraph, open: string, content: string, close: string) => {
    let lineNeededAt = 0;
    let endsWithImage = false;
    const drawn = content.replace(TYPED_SPAN_OR_IMAGE, (tag, offset: number) => {
      const image = /^<img/i.test(tag) ? editorImage(tag) : null;
      if (!image) return tag;
      const end = offset + tag.length;
      const line = offset === lineNeededAt ? EDITOR_LINE : "";
      lineNeededAt = end;
      endsWithImage = end === content.length;
      return line + image;
    });
    return `${open}${drawn}${endsWithImage ? EDITOR_LAST_LINE : ""}${close}`;
  });
}
