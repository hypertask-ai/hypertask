import { storePlanIdForProject } from "@/app/api/ai/_lib/planGate";
import type { TeamId } from "@/lib/ids";

export async function isPaidTeam(
  teamId: TeamId | string | null | undefined
): Promise<boolean> {
  if (!teamId) return false;
  return (await storePlanIdForProject(null, teamId)) !== "Free";
}
