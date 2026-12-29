import type { LanguageModelMiddleware } from "ai";
import { extractProviderErrorReason } from "./providerErrorDetails";

const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;
const EMPTY_TEXT = "(empty)";
const TRUNCATION_NOTE = "[truncated to fit model context]";
export const MAX_TOOL_RESULT_CHARS = 60_000;
export const MAX_TOTAL_TOOL_RESULT_CHARS = 360_000;
export const MIN_TOOL_RESULT_CHARS = 1_000;

type CallParams = Parameters<NonNullable<LanguageModelMiddleware["transformParams"]>>[0]["params"];
type ModelPrompt = CallParams["prompt"];
type ModelMessage = ModelPrompt[number];
type ToolPart = Extract<ModelMessage, { role: "tool" }>["content"][number];
type ToolOutput = Extract<ToolPart, { type: "tool-result" }>["output"];
type JsonValue = Extract<ToolOutput, { type: "json" }>["value"];

function replaceLoneSurrogates(value: unknown): unknown {
  if (typeof value === "string") return value.replace(LONE_SURROGATE, "\uFFFD");
  if (Array.isArray(value)) return value.map(replaceLoneSurrogates);
  if (value === null || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(LONE_SURROGATE, "\uFFFD"), replaceLoneSurrogates(v)]));
}

const isBlank = (text: string) => text.trim() === "";
const jsonSize = (value: JsonValue) => JSON.stringify(value)?.length ?? 0;

function fitText(text: string, limit: number): string {
  if (isBlank(text)) return EMPTY_TEXT;
  return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - TRUNCATION_NOTE.length - 1))}\n${TRUNCATION_NOTE}`;
}

function shrinkStrings(value: JsonValue, maxLen: number): JsonValue {
  if (typeof value === "string") return value.length <= maxLen ? value : `${value.slice(0, Math.max(0, maxLen - 1))}…`;
  if (Array.isArray(value)) return value.map((item) => shrinkStrings(item, maxLen));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = shrinkStrings(v, maxLen);
  return out;
}

function fitJson(value: JsonValue, limit: number, depth = 0): JsonValue {
  if (jsonSize(value) <= limit) return value;
  const fallback = (): JsonValue => {
    const wrap = (preview: string) => ({ truncated: true, note: TRUNCATION_NOTE, preview });
    const preview = JSON.stringify(value).slice(0, limit);
    return wrap(preview.slice(0, Math.max(0, preview.length - (jsonSize(wrap(preview)) - limit))));
  };
  if (depth > 3 || !value || typeof value !== "object" || Array.isArray(value)) return fallback();
  const base: Record<string, JsonValue> = { truncated: true, note: TRUNCATION_NOTE };
  const large: Array<[string, JsonValue]> = [];
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (Array.isArray(item) || jsonSize(item) > 512) large.push([key, item]);
    else base[key] = item;
  }
  if (jsonSize(base) > limit) return fallback();
  for (const [key, item] of large) {
    if (Array.isArray(item)) {
      const compact = item.map((entry) => shrinkStrings(entry, 120));
      base[key] = compact;
      if (jsonSize(base) <= limit) continue;
      const kept: JsonValue[] = [];
      base[key] = kept;
      for (const entry of compact) {
        kept.push(entry);
        if (jsonSize(base) > limit) { kept.pop(); break; }
      }
      if (kept.length < item.length) base[`${key}_omitted`] = item.length - kept.length;
    } else if (typeof item === "string") {
      base[key] = "";
      const room = Math.max(0, limit - jsonSize(base));
      if (room > 0) base[key] = fitText(item, room);
      while (jsonSize(base) > limit && typeof base[key] === "string" && base[key].length > 0) base[key] = base[key].slice(0, Math.max(0, base[key].length - Math.max(1, jsonSize(base) - limit)));
    } else if (item && typeof item === "object") {
      const room = Math.max(0, limit - jsonSize(base) - key.length - 6);
      if (room > 64) base[key] = fitJson(item, room, depth + 1);
    }
  }
  return jsonSize(base) <= limit ? base : fallback();
}

function fitOutput(output: ToolOutput, limit: number): { output: ToolOutput; size: number } {
  if (output.type === "text" || output.type === "error-text") { const value = fitText(output.value, limit); return { output: { ...output, value }, size: value.length }; }
  if (output.type === "json" || output.type === "error-json") { const value = fitJson(output.value, limit); return { output: { ...output, value }, size: jsonSize(value) }; }
  if (output.type !== "content") return { output, size: 0 };
  let size = 0;
  const value = output.value.flatMap((part): typeof output.value => {
    if (part.type !== "text") return [part];
    if (isBlank(part.text) || size >= limit) return [];
    const text = fitText(part.text, limit - size);
    size += text.length;
    return [{ ...part, text }];
  });
  return { output: { ...output, value: value.length > 0 ? value : [{ type: "text", text: EMPTY_TEXT }] }, size };
}

const newestFirst = <I, R>(items: readonly I[], fn: (item: I) => R): R[] => [...items].reverse().map(fn).reverse();

function budgetToolResults(prompt: ModelPrompt): ModelPrompt {
  let remaining = MAX_TOTAL_TOOL_RESULT_CHARS;
  return newestFirst(prompt, (msg): ModelMessage => msg.role !== "tool" ? msg : {
    ...msg,
    content: newestFirst(msg.content, (part): ToolPart => {
      if (part.type !== "tool-result") return part;
      const { output, size } = fitOutput(part.output, Math.max(MIN_TOOL_RESULT_CHARS, Math.min(MAX_TOOL_RESULT_CHARS, remaining)));
      remaining -= size;
      return { ...part, output };
    }),
  });
}

function repairBlankText(message: ModelMessage): ModelMessage[] {
  if (message.role === "assistant") { const content = message.content.filter((p) => p.type !== "text" || !isBlank(p.text)); return content.length > 0 ? [{ ...message, content }] : []; }
  if (message.role === "user") { const content = message.content.filter((p) => p.type !== "text" || !isBlank(p.text)); return [{ ...message, content: content.length > 0 ? content : [{ type: "text", text: EMPTY_TEXT }] }]; }
  return [message];
}

function repairSurrogates(message: ModelMessage): ModelMessage {
  if (message.role !== "assistant") return replaceLoneSurrogates(message) as ModelMessage;
  return { ...message, content: message.content.map((p) => p.type === "reasoning" ? p : replaceLoneSurrogates(p) as typeof p) };
}

export function repairAnthropicPrompt(prompt: ModelPrompt): ModelPrompt {
  return budgetToolResults(prompt.flatMap(repairBlankText)).map(repairSurrogates);
}

export function stripThinkingForAnthropicRetry(params: CallParams): CallParams {
  const prompt = params.prompt.flatMap((message): ModelMessage[] => {
    if (message.role !== "assistant") return [message];
    const content = message.content.filter((part) => part.type !== "reasoning");
    return content.length > 0 ? [{ ...message, content }] : [];
  });
  return { ...params, prompt };
}

async function recoverFromInvalidThinking<Result>(
  params: CallParams,
  attempt: () => PromiseLike<Result>,
  retry: (params: CallParams) => PromiseLike<Result>,
): Promise<Result> {
  try {
    return await attempt();
  } catch (error) {
    if (params.abortSignal?.aborted || extractProviderErrorReason(error) !== "thinking_block_invalid") throw error;
  }
  console.warn("[ai/anthropic-prompt-repair] retrying step without earlier thinking after thinking_block_invalid");
  return retry(stripThinkingForAnthropicRetry(params));
}

export const anthropicPromptRepairMiddleware: LanguageModelMiddleware = {
  specificationVersion: "v4",
  transformParams: async ({ params }) => ({ ...params, prompt: repairAnthropicPrompt(params.prompt) }),
  wrapGenerate: ({ doGenerate, params, model }) => recoverFromInvalidThinking(params, doGenerate, (next) => model.doGenerate(next)),
  wrapStream: ({ doStream, params, model }) => recoverFromInvalidThinking(params, doStream, (next) => model.doStream(next)),
};
