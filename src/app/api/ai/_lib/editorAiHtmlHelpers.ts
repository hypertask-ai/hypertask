const IMG_TAG_RE = /<img\b[^>]*>/gi;
const IMG_SRC_RE = /src\s*=\s*["']([^"']+)["']/i;
const CODE_FENCE_OPEN_RE = /^\s*```[a-zA-Z0-9]*[ \t]*\r?\n?/;
const CODE_FENCE_CLOSE_RE = /\r?\n?[ \t]*```\s*$/;

export function stripCodeFences(text: string) {
  try {
    if (!text) return text;
    let trimmed = text.trim();
    trimmed = trimmed.replace(CODE_FENCE_OPEN_RE, "");
    trimmed = trimmed.replace(CODE_FENCE_CLOSE_RE, "");
    return trimmed.trim();
  } catch {
    return text;
  }
}

function imgSrc(tag: string) {
  const match = IMG_SRC_RE.exec(tag || "");
  return match?.[1];
}

export function reinjectMissingImages(inputHtml: string, outputHtml: string) {
  try {
    const inputTags = Array.from((inputHtml || "").matchAll(IMG_TAG_RE)).map(
      (match) => match[0]
    );
    if (inputTags.length === 0) return outputHtml;

    const outputSrcs = new Set(
      Array.from((outputHtml || "").matchAll(IMG_TAG_RE))
        .map((match) => imgSrc(match[0]))
        .filter((src): src is string => Boolean(src))
    );
    const seen = new Set<string>();
    const missing: string[] = [];

    for (const tag of inputTags) {
      const src = imgSrc(tag);
      if (!src || outputSrcs.has(src) || seen.has(src)) continue;
      seen.add(src);
      missing.push(tag);
    }

    if (missing.length === 0) return outputHtml;
    return (outputHtml || "") + missing.map((tag) => `<p>${tag}</p>`).join("");
  } catch {
    return outputHtml;
  }
}

export function normalizeTiptapOutput(inputHtml: string, outputHtml: string) {
  return reinjectMissingImages(inputHtml, stripCodeFences(outputHtml));
}

const HTML_BLOCK_RE = /<div\b[^>]*\bdata-html-block\b[^>]*><\/div>/gi;
const HTML_BLOCK_PLACEHOLDER_RE = /<!--HTMLBLOCK_(\d+)-->/g;

export function extractHtmlBlocks(html: string): {
  stripped: string;
  blocks: string[];
} {
  const blocks: string[] = [];
  const stripped = (html || "").replace(HTML_BLOCK_RE, (match) => {
    const index = blocks.length;
    blocks.push(match);
    return `<!--HTMLBLOCK_${index}-->`;
  });
  return { stripped, blocks };
}

export function reattachHtmlBlocks(html: string, blocks: string[]): string {
  if (blocks.length === 0) return html || "";
  const used = new Set<number>();
  let out = (html || "").replace(HTML_BLOCK_PLACEHOLDER_RE, (_match, n) => {
    const index = Number(n);
    if (blocks[index] != null) {
      used.add(index);
      return blocks[index];
    }
    return "";
  });
  const lost = blocks.filter((_, index) => !used.has(index));
  if (lost.length > 0) out += lost.join("");
  return out;
}

export function extractImgSrcs(htmlText: string) {
  const srcs = new Set<string>();
  for (const match of (htmlText || "").matchAll(IMG_TAG_RE)) {
    const src = imgSrc(match[0]);
    if (src) srcs.add(src.trim());
  }
  return srcs;
}

export function filterOneImagePass(text: string, allowedSrcs: Set<string>) {
  const out: string[] = [];
  let i = 0;
  const lower = text.toLowerCase();

  while (true) {
    const start = lower.indexOf("<img", i);
    if (start === -1) {
      const rest = text.slice(i);
      let keep = 0;
      for (let k = Math.min(4, rest.length); k > 0; k--) {
        if ("<img".startsWith(rest.slice(-k).toLowerCase())) {
          keep = k;
          break;
        }
      }
      if (keep) {
        out.push(rest.slice(0, -keep));
        return { emit: out.join(""), leftover: rest.slice(-keep) };
      }
      out.push(rest);
      return { emit: out.join(""), leftover: "" };
    }

    out.push(text.slice(i, start));
    const end = text.indexOf(">", start);
    if (end === -1) {
      return { emit: out.join(""), leftover: text.slice(start) };
    }

    const tag = text.slice(start, end + 1);
    const src = imgSrc(tag)?.trim();
    if (src && allowedSrcs.has(src)) out.push(tag);
    i = end + 1;
  }
}
