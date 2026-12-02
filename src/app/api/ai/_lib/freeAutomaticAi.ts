import { SharedAiAllowanceExceededError } from "@/app/api/ai/_lib/allowanceExceededError";
import { boardHasRecentHumanActivity } from "@/lib/ai/humanBoardActivity";
import {
  aiAllowancePeriod,
  FREE_AUTOMATIC_AI_IDLE_BOARD_MESSAGE,
  FREE_TEAM_AUTOMATIC_AI_ALLOWANCE_USD,
} from "@/lib/aiAllowancePolicy";

export const SYSTEM_AI_ALLOWANCE_MULTIPLIER = 10;

export function systemLaneCapUsd(allowanceUsd: number, freeAutomatic: boolean): number {
  return freeAutomatic ? FREE_TEAM_AUTOMATIC_AI_ALLOWANCE_USD : allowanceUsd * SYSTEM_AI_ALLOWANCE_MULTIPLIER;
}

function boardIdFromProviderOptions(providerOptions: unknown): number | null {
  const tags = (providerOptions as { gateway?: { tags?: unknown } } | null)?.gateway?.tags;
  if (!Array.isArray(tags)) return null;
  const boardIds = tags.flatMap((tag) => {
    const match = typeof tag === "string" ? /^board:(\d+)$/.exec(tag.trim()) : null;
    return match ? [Number(match[1])] : [];
  });
  return boardIds.length === 1 ? boardIds[0] : null;
}

export async function assertFreeAutomaticBoardActive(providerOptions: unknown): Promise<void> {
  const boardId = boardIdFromProviderOptions(providerOptions);
  if (boardId === null || await boardHasRecentHumanActivity(boardId)) return;
  throw new SharedAiAllowanceExceededError(aiAllowancePeriod().key, "month", FREE_AUTOMATIC_AI_IDLE_BOARD_MESSAGE);
}
