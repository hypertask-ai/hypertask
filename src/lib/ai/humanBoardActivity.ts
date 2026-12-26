import type { Agent } from "@prisma/client";
import { parseProjectId, type ProjectId } from "@/lib/ids";
import { getRedis } from "@/lib/redis";

export const HUMAN_BOARD_ACTIVITY_DAYS = 14;
const HUMAN_BOARD_ACTIVITY_TTL_SECONDS = HUMAN_BOARD_ACTIVITY_DAYS * 86_400;
const RECORD_THROTTLE_MS = 60 * 60 * 1000;
const MAX_REMEMBERED_BOARDS = 10_000;
const recentlyRecorded = new Map<ProjectId, number>();

export type BoardActor = { agentId?: Agent["id"] | null; source?: string };

export const humanBoardActivityKey = (projectId: ProjectId) => `ai-automatic:human-board-activity:${projectId}`;

export function isHumanBoardActor(actor: BoardActor): boolean {
  return !actor.agentId && actor.source !== "cli-bearer";
}

function boardId(projectId: unknown): ProjectId | null {
  const parsed = parseProjectId(Number(projectId));
  return parsed.ok ? parsed.value : null;
}

export async function recordHumanBoardActivity(projectId: unknown, actor: BoardActor, now = Date.now()): Promise<void> {
  const id = boardId(projectId);
  if (id === null || !isHumanBoardActor(actor)) return;
  if (now - (recentlyRecorded.get(id) ?? Number.NEGATIVE_INFINITY) < RECORD_THROTTLE_MS) return;
  if (recentlyRecorded.size >= MAX_REMEMBERED_BOARDS) recentlyRecorded.clear();
  recentlyRecorded.set(id, now);
  try {
    const redis = await getRedis();
    await redis.set(humanBoardActivityKey(id), String(now), "EX", HUMAN_BOARD_ACTIVITY_TTL_SECONDS);
  } catch (error) {
    recentlyRecorded.delete(id);
    console.warn("[humanBoardActivity] could not record board activity", error);
  }
}

export async function boardHasRecentHumanActivity(projectId: unknown): Promise<boolean> {
  const id = boardId(projectId);
  if (id === null) return false;
  const redis = await getRedis();
  return (await redis.exists(humanBoardActivityKey(id))) > 0;
}
