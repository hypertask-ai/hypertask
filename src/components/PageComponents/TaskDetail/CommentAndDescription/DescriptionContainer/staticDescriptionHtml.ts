import { type Node, parse } from "node-html-parser";
import { normalizeRichHtmlForRender } from "@/utils/helperFunctions/normalizeRichHtmlForRender";
import { linkifyHtml } from "@/utils/helperFunctions/linkifyHtml";
import { drawImagesLikeEditor } from "@/components/RTE/Extensions/resizableMedia/staticMediaHtml";

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*)?)\/?>/g;
const BLOCKS = new Set(["p", "h1", "h2", "h3", "ul", "ol", "li"]);
const INLINE = new Set(["strong", "b", "em", "i", "u", "s", "a", "br", "mark"]);
const LINK_ATTRS = /^\s+href="(?:https?:\/\/|mailto:|\/)[^"<>]*"(?:\s+target="_blank")?(?:\s+rel="[^"<>]*")?\s*$/i;
const MARK_ATTRS = /^ data-color="#([\da-f]{6})" style="background-color: rgb\((\d{1,3}), (\d{1,3}), (\d{1,3})\); color: inherit;"$/i;
const RAW_BRACKET = /[<>]/;

const LOOSE_WHITESPACE = /[\n\r\t ​]|\s{2}|<(?:p|li|h[1-3])>\s|\s<\/(?:p|li|h[1-3])>|<\/?(?:p|h[1-3]|ul|ol|li)>\s+<|<br\s*\/?>\s|\s<br/i;

const BARE_DOCUMENT = /^<html><head>\s*<\/head>\s*<body>([\s\S]*)<\/body>\s*<\/html>$/i;

function unwrapBareDocument(html: string): string | null {
  const match = BARE_DOCUMENT.exec(html);
  if (!match) return html;
  return /<\/?(?:html|head|body)\b/i.test(match[1]) ? null : match[1].trim();
}

export function isPlainDescriptionHtml(raw: string | null | undefined, appSaved = false, allowHighlight = false): boolean {
  if (!raw || !raw.trim()) return false;
  const html = appSaved ? unwrapBareDocument(raw.trim()) : raw.trim();
  if (!html) return false;
  if (LOOSE_WHITESPACE.test(html)) return false;
  const stack: string[] = [];
  let hasText = false;
  let cursor = 0;
  TAG.lastIndex = 0;
  for (let match = TAG.exec(html); match; match = TAG.exec(html)) {
    const text = html.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    const [, closing, name, attrs] = match;
    const tag = name.toLowerCase();
    if (RAW_BRACKET.test(text)) return false;
    if (stack.length === 0 && text.trim()) return false;
    if (text.trim()) hasText = true;
    if (!BLOCKS.has(tag) && !INLINE.has(tag)) return false;
    if (tag === "a") {
      if (!closing && !LINK_ATTRS.test(attrs)) return false;
    } else if (tag === "mark") {
      if (!allowHighlight || (!closing && stack.includes("mark"))) return false;
      if (stack.includes("li") && !stack.includes("p")) return false;
      if (attrs.trim()) {
        const highlight = MARK_ATTRS.exec(attrs);
        if (closing || !highlight) return false;
        const [, hex, red, green, blue] = highlight;
        const channels = [red, green, blue].map(Number);
        if (channels.some((value) => value > 255) || parseInt(hex, 16) !== channels[0] * 65536 + channels[1] * 256 + channels[2]) return false;
      }
    } else if (attrs.trim() && !(appSaved && tag === "ol" && attrs === ' class="numbered-list"')) return false;
    if (tag === "br") {
      if (/^\s*<\/p>/i.test(html.slice(cursor))) return false;
      continue;
    }
    if (closing) {
      if (stack.pop() !== tag) return false;
    } else {
      const parent = stack[stack.length - 1];
      if (BLOCKS.has(tag) && tag !== "li" && parent && parent !== "li") return false;
      if (tag === "li" && parent !== "ul" && parent !== "ol") return false;
      if (parent === "li" && /^h[1-3]$/.test(tag)) return false;
      if (INLINE.has(tag) && !parent) return false;
      stack.push(tag);
    }
  }
  if (stack.length || html.slice(cursor).trim()) return false;
  return !allowHighlight || hasText;
}

const EMPTY_PARAGRAPH = '<p><br class="ProseMirror-trailingBreak"></p>';

const BLOCK_NAMES = "p|h[1-6]|ul|ol|pre|blockquote|table|div|section|article|figure|details|hr|iframe|video";
const BLOCK_NAME = new RegExp(`^(?:${BLOCK_NAMES})$`, "i");
const LOOSE_TEXT = new RegExp(`(?:^|</(?:${BLOCK_NAMES})>)\\s*(?!\\s|$|</|<(?:${BLOCK_NAMES})\\b)`, "i");

const isBlock = (node: Node) => node.nodeType === 1 && BLOCK_NAME.test(node.rawTagName);

function wrapLooseText(html: string): string {
  if (!LOOSE_TEXT.test(html)) return html;
  let wrapped = "";
  let loose = "";
  const closeParagraph = () => {
    wrapped += loose.trim() ? `<p>${loose.trim()}</p>` : loose;
    loose = "";
  };
  for (const node of parse(html, { comment: false, lowerCaseTagName: true }).childNodes) {
    if (isBlock(node)) {
      closeParagraph();
      wrapped += node.toString();
    } else loose += node.toString();
  }
  closeParagraph();
  return wrapped;
}

export function isEmptyEditorHtml(html: string): boolean {
  return html.replaceAll(EMPTY_PARAGRAPH, "") === "";
}

export function toEditorHtml(raw: string): string {
  let html = drawImagesLikeEditor(wrapLooseText(linkifyHtml(normalizeRichHtmlForRender(raw))))
    .replace(/[ \t\r\n\f]+$/, "")
    .replace(/<(\/?)b>/g, "<$1strong>")
    .replace(/<(\/?)i>/g, "<$1em>")
    .replace(/<ol>/g, '<ol class="numbered-list">')
    .replace(/<a href="([^"]*)">/g, '<a target="_blank" rel="noopener noreferrer nofollow" href="$1">')
    .replace(/<p>\s*<\/p>/g, EMPTY_PARAGRAPH);
  if (!html.endsWith("</p>")) html += EMPTY_PARAGRAPH;
  return html;
}
