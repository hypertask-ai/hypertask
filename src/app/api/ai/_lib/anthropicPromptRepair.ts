import type { LanguageModelMiddleware } from "ai";

const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;

type TransformParams = NonNullable<LanguageModelMiddleware["transformParams"]>;
type ModelPrompt = Parameters<TransformParams>[0]["params"]["prompt"];

function replaceLoneSurrogates(value: unknown): unknown {
  if (typeof value === "string") return value.replace(LONE_SURROGATE, "\uFFFD");
  if (Array.isArray(value)) return value.map(replaceLoneSurrogates);
  if (value === null || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key.replace(LONE_SURROGATE, "\uFFFD"),
    replaceLoneSurrogates(item),
  ]));
}

export function repairAnthropicPrompt(prompt: ModelPrompt): ModelPrompt {
  const nonBlank = prompt.flatMap((message): ModelPrompt => {
    if (message.role !== "assistant") return [message];
    const content = message.content.filter((part) => part.type !== "text" || part.text.trim() !== "");
    return content.length > 0 ? [{ ...message, content }] : [];
  });
  return replaceLoneSurrogates(nonBlank) as ModelPrompt;
}

export const anthropicPromptRepairMiddleware: LanguageModelMiddleware = {
  specificationVersion: "v4",
  transformParams: async ({ params }) => ({ ...params, prompt: repairAnthropicPrompt(params.prompt) }),
};
