import { createHash } from "node:crypto";

import { batchEligibleWhenCapped } from "@/lib/ai/spend/remainingSpend";

import {
  labelClassifierPrompt,
  LABEL_CLASSIFIER_INSTRUCTIONS,
  LABEL_CLASSIFIER_MAX_OUTPUT_TOKENS,
  parseMatchingLabelIds,
  type AiLabelDefinition,
} from "@/lib/ai/labelClassifierOutput";
import type { ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import {
  parseSlackSummaryOutput,
  renderSlackSummaryComment,
  SLACK_SUMMARY_JSON_INSTRUCTIONS,
  SLACK_SUMMARY_MAX_OUTPUT_TOKENS,
  SLACK_SUMMARY_SYSTEM,
  slackSummaryPrompt,
} from "@/lib/slack/threadSummaryPrompt";

export const BATCH_PRICE_MULTIPLIER = 0.5;
export const BATCH_MAX_REQUESTS = 1000;
export const BATCH_STALE_MS = 25 * 60 * 60 * 1000;
export const BATCH_USAGE_PROVIDER = "gateway-batch";

export function batchEligibleFunding(source: "customer" | "managed" | "shared", planMode = false, holdsOn = false): boolean {
  return batchEligibleWhenCapped(source, planMode, holdsOn);
}

export type BatchKind = "slack-summary" | "smart-label";

export type SlackSummaryBatchItem = {
  threadId: string;
  taskIds: number[];
  projectId: ProjectId | number | null;
  lastMessageTsAtSubmit: string;
  participants: string[];
  permalink: string;
  deliveredTaskIds?: number[];
};

export type SmartLabelBatchItem = {
  taskId: TaskId | number;
  projectId: ProjectId | number;
  labelId: string;
  promptAtSubmit: string;
  contentHash: string;
  snapshotAt: string;
  classificationSnapshot?: { inputHash: string; assigned: boolean };
};

export function labelTaskContentHash(task: { title: string; description: string }): string {
  return createHash("sha256").update(JSON.stringify([task.title, task.description])).digest("hex");
}

export function batchIdempotencyKey(
  kind: BatchKind,
  teamId: TeamId | string,
  requests: Array<{ id: string; prompt: string }>,
): string {
  const hash = createHash("sha256");
  for (const request of [...requests].sort((a, b) => a.id.localeCompare(b.id))) {
    hash.update(JSON.stringify([request.id, request.prompt]));
  }
  return `htpr-7098:${kind}:${teamId}:${hash.digest("hex").slice(0, 32)}`;
}

export type BatchTextRequest = {
  id: string;
  type: "text";
  model: string;
  instructions: string;
  prompt: string;
  maxOutputTokens: number;
};

export function buildSlackSummaryBatchRequest(args: {
  id: string;
  model: string;
  transcript: string;
}): BatchTextRequest {
  return {
    id: args.id,
    type: "text",
    model: args.model,
    instructions: `${SLACK_SUMMARY_SYSTEM}\n\n${SLACK_SUMMARY_JSON_INSTRUCTIONS}`,
    prompt: slackSummaryPrompt(args.transcript),
    maxOutputTokens: SLACK_SUMMARY_MAX_OUTPUT_TOKENS,
  };
}

export function buildSmartLabelBatchRequest(args: {
  id: string;
  model: string;
  task: { title: string; description: string };
  definitions: AiLabelDefinition[];
}): BatchTextRequest {
  return {
    id: args.id,
    type: "text",
    model: args.model,
    instructions: LABEL_CLASSIFIER_INSTRUCTIONS,
    prompt: labelClassifierPrompt(args.task, args.definitions),
    maxOutputTokens: LABEL_CLASSIFIER_MAX_OUTPUT_TOKENS,
  };
}

export function groupByKey<T>(entries: T[], keyOf: (entry: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return groups;
}

export function chunkForBatch<T>(entries: T[], size = BATCH_MAX_REQUESTS): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < entries.length; index += size) {
    chunks.push(entries.slice(index, index + size));
  }
  return chunks;
}

export function batchCostUsd(normalCostUsd: number | null | undefined): number | null {
  return typeof normalCostUsd === "number" && Number.isFinite(normalCostUsd)
    ? normalCostUsd * BATCH_PRICE_MULTIPLIER
    : null;
}

export type BatchItemOutcome =
  | {
      id: string;
      status: "succeeded";
      text: string;
      usage: {
        inputTokens: number;
        outputTokens: number;
        cachedInputTokens: number | null;
        cacheWriteInputTokens: number | null;
      };
    }
  | { id: string; status: "failed" | "cancelled" | "expired" };

type SdkItemResult = {
  id: string;
  status: string;
  text?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
  };
};

export function outcomesForItems(itemIds: string[], results: SdkItemResult[]): BatchItemOutcome[] {
  const byId = new Map(results.map((result) => [result.id, result]));
  return itemIds.map((id): BatchItemOutcome => {
    const result = byId.get(id);
    if (!result) return { id, status: "failed" };
    if (result.status === "succeeded" && typeof result.text === "string") {
      const details = result.usage?.inputTokenDetails;
      return {
        id,
        status: "succeeded",
        text: result.text,
        usage: {
          inputTokens: result.usage?.inputTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
          cachedInputTokens: details?.cacheReadTokens ?? null,
          cacheWriteInputTokens: details?.cacheWriteTokens ?? null,
        },
      };
    }
    return {
      id,
      status: result.status === "cancelled" || result.status === "expired" ? result.status : "failed",
    };
  });
}

export type SlackBatchAction =
  | { type: "comment"; html: string }
  | { type: "retry" };

export function slackActionForOutcome(
  outcome: BatchItemOutcome,
  item: Pick<SlackSummaryBatchItem, "participants" | "permalink">,
): SlackBatchAction {
  if (outcome.status !== "succeeded") return { type: "retry" };
  const summary = parseSlackSummaryOutput(outcome.text);
  if (!summary) return { type: "retry" };
  return { type: "comment", html: renderSlackSummaryComment(summary, item.participants, item.permalink) };
}

export async function slackHtmlWithInstantFallback(
  outcome: BatchItemOutcome,
  item: Pick<SlackSummaryBatchItem, "participants" | "permalink">,
  instant: () => Promise<string | null>,
): Promise<
  | { type: "comment"; html: string; via: "batch" | "instant" }
  | { type: "empty" }
  | { type: "failed" }
> {
  const action = slackActionForOutcome(outcome, item);
  if (action.type === "comment") return { type: "comment", html: action.html, via: "batch" };
  try {
    const html = await instant();
    return html ? { type: "comment", html, via: "instant" } : { type: "empty" };
  } catch {
    return { type: "failed" };
  }
}

export function batchEligibleModel(model: string): boolean {
  return model.startsWith("anthropic/");
}

export type LabelBatchAction =
  | { type: "verdict"; matchingLabelIds: string[]; definitions: AiLabelDefinition[] }
  | { type: "instant"; definitions: AiLabelDefinition[] };

export function labelActionForOutcome(
  outcome: BatchItemOutcome,
  item: Pick<SmartLabelBatchItem, "labelId" | "promptAtSubmit">,
): LabelBatchAction {
  const definitions = [{ labelId: item.labelId, prompt: item.promptAtSubmit }];
  if (outcome.status !== "succeeded") return { type: "instant", definitions };
  const matchingLabelIds = parseMatchingLabelIds(outcome.text.trim(), definitions);
  return matchingLabelIds === null ? { type: "instant", definitions } : { type: "verdict", matchingLabelIds, definitions };
}

export function nextSummarizedTs(current: string | null, submitted: string): string {
  if (!current) return submitted;
  const currentValue = Number.parseFloat(current);
  const submittedValue = Number.parseFloat(submitted);
  if (!Number.isFinite(currentValue)) return submitted;
  return Number.isFinite(submittedValue) && submittedValue > currentValue ? submitted : current;
}

export function isBatchStale(createdAt: Date, nowMs = Date.now()): boolean {
  return nowMs - createdAt.getTime() > BATCH_STALE_MS;
}

export function buildBatchUsageRow(args: {
  kind: BatchKind;
  userId: UserId | number;
  teamId: TeamId | string;
  projectId: ProjectId | number | null;
  taskId: TaskId | number | null;
  model: string;
  usage: Extract<BatchItemOutcome, { status: "succeeded" }>["usage"];
  normalCostUsd: number | null;
}) {
  const { usage } = args;
  return {
    userId: args.userId,
    teamId: args.teamId,
    projectId: args.projectId,
    taskId: args.taskId,
    provider: BATCH_USAGE_PROVIDER,
    model: args.model,
    feature: args.kind === "slack-summary" ? "summary" : "smart-label",
    outcome: "ok",
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    cacheWriteInputTokens: usage.cacheWriteInputTokens,
    totalTokens: usage.inputTokens + usage.outputTokens,
    costUsd: batchCostUsd(args.normalCostUsd),
  };
}
