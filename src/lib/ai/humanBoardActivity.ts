import { getRedis } from "@/lib/redis";

export const HUMAN_BOARD_ACTIVITY_DAYS = 14;
const HUMAN_BOARD_ACTIVITY_TTL_SECONDS = HUMAN_BOARD_ACTIVITY_DAYS * 86_400;
const RECORD_THROTTLE_MS = 60 * 60 * 1000;
const MAX_REMEMBERED_BOARDS = 10_000;
const recentlyRecorded = new Map<number, number>();

export type BoardActor = { agentId?: string | null; source?: string };

export const humanBoardActivityKey = (projectId: number) => `ai-automatic:human-board-activity:${projectId}`;

export function isHumanBoardActor(actor: BoardActor): boolean {
  return !actor.agentId && actor.source !== "cli-bearer";
}

function boardId(projectId: unknown): number | null {
  const id = Number(projectId);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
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

export async function boardHasRecentHumanActivity(projectId: number): Promise<boolean> {
  const redis = await getRedis();
  return (await redis.exists(humanBoardActivityKey(projectId))) > 0;
}
