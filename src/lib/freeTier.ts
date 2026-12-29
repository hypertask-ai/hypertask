import { storePlanIdForProject } from "@/app/api/ai/_lib/planGate";
import type { Team } from "@prisma/client";

export async function isPaidTeam(
  teamId: Team["id"] | null | undefined
): Promise<boolean> {
  if (!teamId) return false;
  return (await storePlanIdForProject(null, teamId)) !== "Free";
}
