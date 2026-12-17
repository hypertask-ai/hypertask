import { renderPrompt } from "@/lib/ai/prompts/registry";
import { I_HAVE_ADHD_SKILL, STRUCTURED_WRITING_STYLE, UNSLOP_SKILL, WEB_WRITING_SKILL } from "@/app/api/ai/_lib/writingSkills";
import { createTaskWriterSystemPromptTemplate, wrapTaskWriterContext } from "@/app/api/ai/_lib/taskWriterPrompt";
import { createBoardTemplatesBlock, type BoardTemplateContext } from "@/app/api/ai/_lib/boardTemplateContext";

export const NVC_STYLE_RULE = renderPrompt("nvc-style-rule");

export const HOUSE_OUTPUT_STYLE = renderPrompt("house-output-style", (NVC_STYLE_RULE));

export const TASK_AUTHORING_STYLE = renderPrompt("task-authoring-style", (UNSLOP_SKILL), (I_HAVE_ADHD_SKILL), "");

export const TASK_AUTHORING_WEB_STYLE = renderPrompt("task-authoring-web-style", (WEB_WRITING_SKILL), (UNSLOP_SKILL), "");

export function createTaskAuthoringStyle(boardFormat: boolean, oldStructure = false, taskTemplates = false) {
  const rule = [
    boardFormat ? renderPrompt("task-writer-board-format-rule") : "",
    taskTemplates ? renderPrompt("task-writer-template-ideation-rule") : "",
  ].filter(Boolean).join("\n\n");
  return oldStructure
    ? renderPrompt("task-authoring-web-old-structure-style", WEB_WRITING_SKILL, UNSLOP_SKILL, rule)
    : renderPrompt("task-authoring-web-style", WEB_WRITING_SKILL, UNSLOP_SKILL, rule);
}

export function createPromptForTiptapForwardSlash(
  mode = "FixSpellingAndGrammar",
  inputHtml = "",
  instruction = "",
) {
  if (mode === "FixSpellingAndGrammar") {
    return renderPrompt("editor-ai-prompts-context-4", (NVC_STYLE_RULE));
  }

  if (mode === "Summarize") {
    return renderPrompt("editor-ai-prompts-context-5", (HOUSE_OUTPUT_STYLE));
  }

  if (mode === "MakeShorter") {
    return renderPrompt("editor-ai-prompts-context-6", (HOUSE_OUTPUT_STYLE));
  }

  if (mode.startsWith("Translate")) {
    const language = mode.includes(":")
      ? mode.split(":", 2)[1]?.trim() || "English"
      : "English";
    return renderPrompt("editor-ai-prompts-context-7", (language));
  }

  if (mode === "Simplify") {
    return renderPrompt("editor-ai-prompts-context-8", (HOUSE_OUTPUT_STYLE));
  }

  if (mode === "Unslop") {
    return renderPrompt("editor-ai-prompts-context-9", (HOUSE_OUTPUT_STYLE));
  }

  if (mode === "ImproveReadability" || mode === "Structured") {
    return renderPrompt("editor-ai-prompts-context-10", (STRUCTURED_WRITING_STYLE), (HOUSE_OUTPUT_STYLE));
  }

  if (mode === "CustomEdit" || mode.startsWith("CustomEdit:")) {
    const requestedInstruction =
      instruction.trim() || mode.slice("CustomEdit:".length).trim();
    return renderPrompt("editor-ai-prompts-context-11", (requestedInstruction || "Improve the writing while preserving meaning."), (HOUSE_OUTPUT_STYLE));
  }

  if (mode === "WriteContent" || mode.startsWith("WriteContent:")) {
    const requestedInstruction =
      instruction.trim() || mode.slice("WriteContent:".length).trim();
    return renderPrompt("editor-ai-prompts-context-12", (requestedInstruction || "Write a short useful draft."), (TASK_AUTHORING_STYLE));
  }

  return renderPrompt("editor-ai-prompts-context-13");
}

export function createKanbanSystemPrompt(mode = "default", authoringStyle = TASK_AUTHORING_STYLE) {
  if (mode === "task_writer") {
    return createTaskWriterSystemPromptTemplate(authoringStyle);
  }

  if (mode === "write_with_ai") {
    return renderPrompt("editor-ai-prompts-context-14", (authoringStyle));
  }

  return renderPrompt("editor-ai-prompts-context-15");
}

export function createTaskAndModelContext(args: {
  taskIds?: number[];
  modelSelected: string;
  taskDescription?: string;
  taskTitle?: string;
}) {
  const taskIds = args.taskIds ?? [];
  let context = renderPrompt("editor-ai-prompts-context-16", (args.modelSelected));

  if (taskIds.length > 1) {
    context += renderPrompt("editor-ai-prompts-context-17", (taskIds[0]), (taskIds.slice(1).join(", ")), (taskIds[0]), (taskIds.slice(1).join(", ")));
  }

  if (
    (args.taskDescription ?? "").length > 0 &&
    (args.taskTitle ?? "").length > 0
  ) {
    context += renderPrompt("editor-ai-prompts-context-18", (args.taskTitle), (escapeHtml(args.taskDescription ?? "")));
  }

  return context;
}

export function createUploadedDocumentsContext(uploadedDocuments: string) {
  return renderPrompt("editor-ai-prompts-context-19", (uploadedDocuments));
}

export function createTaskWriterPromptParts(args: {
  aiMode?: string | null;
  customInstructions?: string | null;
  boardTemplates?: BoardTemplateContext[];
  modelSelected: string;
  taskIds?: number[];
  taskDescription?: string | null;
  taskTitle?: string | null;
  retrievedContext: string;
  uploadedDocumentContext?: string;
  input: string;
  authoringStyle?: string;
}) {
  const promptMode =
    args.aiMode === "AiTaskWriter"
      ? "task_writer"
      : args.aiMode === "WriteWithAI"
        ? "write_with_ai"
        : "default";

  const instructions = createKanbanSystemPrompt(promptMode, args.authoringStyle);

  const reminderParts: string[] = [];
  const customInstructions = args.customInstructions
    ? `<CUSTOM_INSTRUCTION>${args.customInstructions}</CUSTOM_INSTRUCTION>`
    : "";
  if (customInstructions) reminderParts.push(customInstructions);
  const boardTemplates = createBoardTemplatesBlock(args.boardTemplates);
  if (boardTemplates) reminderParts.push(boardTemplates);

  const escapedDescription = escapeHtml(args.taskDescription ?? "");
  const taskModelContext = createTaskAndModelContext({
    taskIds: args.taskIds,
    modelSelected: args.modelSelected,
    taskDescription: escapedDescription,
    taskTitle: args.taskTitle ?? "",
  });
  if (taskModelContext) reminderParts.push(taskModelContext);

  if (args.uploadedDocumentContext) {
    reminderParts.push(
      createUploadedDocumentsContext(args.uploadedDocumentContext)
    );
  }

  const systemReminder = reminderParts.length
    ? "<system-reminder>\n" +
      reminderParts.join("\n") +
      "\n</system-reminder>\n\n"
    : "";
  const retrievedContext = args.retrievedContext
    ? wrapTaskWriterContext(args.retrievedContext) + "\n\n"
    : "";
  const input = systemReminder + retrievedContext + args.input;

  return { instructions, input };
}

export function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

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
