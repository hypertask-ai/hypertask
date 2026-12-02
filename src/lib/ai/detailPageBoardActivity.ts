import { headers } from "next/headers";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isGuestUser } from "@/lib/demo/guest";
import { recordHumanBoardActivity } from "@/lib/ai/humanBoardActivity";

export async function recordDetailPageBoardActivity(projectId: unknown, viewer: { id: number; uid?: string | null }): Promise<void> {
  if (isGuestUser(viewer)) return;
  const principal = await getSessionUser(await headers()).catch(() => null);
  if (principal?.userId !== viewer.id) return;
  await recordHumanBoardActivity(projectId, principal);
}
