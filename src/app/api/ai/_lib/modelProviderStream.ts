import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";
import {
  classifyGatewayFailureCause,
  classifySafeProviderError,
  reportAiFundingIncident,
} from "@/app/api/ai/_lib/aiFunding";
import { sharedAiAllowanceErrorMessage } from "@/app/api/ai/_lib/sharedAllowance";

const USER_VISIBLE_STREAM_CHUNK_TYPES = new Set([
  "text-delta",
  "reasoning-delta",
  "tool-input-delta",
  "tool-call",
  "file",
  "source",
  "finish",
]);
function isFailedFinishChunk(chunk: { type?: string; finishReason?: { unified?: string } }): boolean {
  return chunk.type === "finish" && chunk.finishReason?.unified === "error";
}

export function failedFinishReason(result: { finishReason?: { unified?: string } }): Error | undefined {
  return result.finishReason?.unified === "error"
    ? new Error("AI generation finished with an error")
    : undefined;
}

function streamFailureReason(chunk: { type?: string; error?: unknown; finishReason?: { unified?: string } }): unknown {
  if (chunk.type === "error") return chunk.error;
  if (isFailedFinishChunk(chunk)) return new Error("AI stream finished with an error");
  return undefined;
}

function isUserVisibleStreamChunk(chunk: { type?: string; delta?: string; finishReason?: { unified?: string } }): boolean {
  if (isFailedFinishChunk(chunk)) return false;
  return typeof chunk.type === "string" && USER_VISIBLE_STREAM_CHUNK_TYPES.has(chunk.type) &&
    (!("delta" in chunk) || Boolean(chunk.delta));
}

export function createGatewayFailureReportingMiddleware(
  fundingSource: "managed" | "shared",
): LanguageModelMiddleware {
  const notify = (error: unknown, aborted?: boolean) => {
    if (aborted || sharedAiAllowanceErrorMessage(error)) return;
    const cause = classifyGatewayFailureCause(error);
    void reportAiFundingIncident({
      cause,
      provider: "gateway",
      fundingSource,
      errorClass: classifySafeProviderError(error),
    });
  };
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      try {
        const result = await doGenerate();
        const failure = failedFinishReason(result);
        if (failure) notify(failure, params.abortSignal?.aborted);
        return result;
      } catch (error) {
        notify(error, params.abortSignal?.aborted);
        throw error;
      }
    },
    wrapStream: async ({ doStream, params }) => {
      try {
        const result = await doStream();
        const reader = result.stream.getReader();
        return {
          ...result,
          stream: new ReadableStream({
            async pull(controller) {
              try {
                const item = await reader.read();
                if (item.done) {
                  controller.close();
                  return;
                }
                const failure = streamFailureReason(item.value);
                if (failure !== undefined) {
                  notify(failure, params.abortSignal?.aborted);
                }
                controller.enqueue(item.value);
              } catch (error) {
                notify(error, params.abortSignal?.aborted);
                controller.error(error);
              }
            },
            async cancel(reason) {
              await reader.cancel(reason);
            },
          }),
        };
      } catch (error) {
        notify(error, params.abortSignal?.aborted);
        throw error;
      }
    },
  };
}

export async function wrapAnthropicStreamWithFallback<
  TResult extends { stream: ReadableStream<LanguageModelV4StreamPart> },
>(
  startDirectStream: () => PromiseLike<TResult>,
  startFallbackStream: (error: unknown) => PromiseLike<TResult>,
  reportDirectError: (error: unknown) => void,
  canFallback: () => boolean,
  isAborted: () => boolean,
  recordReplacedUsage: (chunk: LanguageModelV4StreamPart) => Promise<void>,
): Promise<TResult> {
  let result: TResult;
  try {
    result = await startDirectStream();
  } catch (error) {
    reportDirectError(error);
    if (isAborted() || !canFallback()) throw error;
    return startFallbackStream(error);
  }
  const reader = result.stream.getReader();
  const buffered: LanguageModelV4StreamPart[] = [];
  while (true) {
    let item: Awaited<ReturnType<typeof reader.read>>;
    try {
      item = await reader.read();
    } catch (error) {
      reportDirectError(error);
      await reader.cancel().catch((cancelError: unknown) => {
        console.warn("[ai/model-stream] Could not cancel the failed direct stream", cancelError instanceof Error ? cancelError.name : "unknown");
      });
      if (isAborted() || !canFallback()) throw error;
      return startFallbackStream(error);
    }
    if (item.done) {
      return {
        ...result,
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            for (const chunk of buffered) controller.enqueue(chunk);
            controller.close();
          },
        }),
      };
    }
    const failure = streamFailureReason(item.value);
    if (failure !== undefined) {
      reportDirectError(failure);
      await reader.cancel().catch((cancelError: unknown) => {
        console.warn("[ai/model-stream] Could not cancel the failed direct stream", cancelError instanceof Error ? cancelError.name : "unknown");
      });
      if (!isAborted() && canFallback()) {
        if (isFailedFinishChunk(item.value)) await recordReplacedUsage(item.value);
        return startFallbackStream(failure);
      }
      return {
        ...result,
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            for (const chunk of buffered) controller.enqueue(chunk);
            controller.enqueue(item.value);
            controller.close();
          },
        }),
      };
    }
    buffered.push(item.value);
    if (isUserVisibleStreamChunk(item.value)) break;
  }
  let bufferedIndex = 0;
  return {
    ...result,
    stream: new ReadableStream<LanguageModelV4StreamPart>({
      async pull(controller) {
        if (bufferedIndex < buffered.length) {
          controller.enqueue(buffered[bufferedIndex]);
          bufferedIndex += 1;
          return;
        }
        try {
          const item = await reader.read();
          if (item.done) {
            controller.close();
            return;
          }
          const failure = streamFailureReason(item.value);
          if (failure !== undefined) reportDirectError(failure);
          controller.enqueue(item.value);
        } catch (error) {
          reportDirectError(error);
          controller.error(error);
        }
      },
      async cancel(reason) {
        await reader.cancel(reason);
      },
    }),
  };
}
