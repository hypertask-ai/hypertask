import type { Team } from "@prisma/client";
import type { TeamId } from "@/lib/ids";

export const INTERNAL_COMP_TEAM_IDS = new Set<TeamId>([
  "08f79efd-770e-4e32-9728-65e6d29ec893" as TeamId,
]);

export function isInternalCompTeam(
  teamId: Team["id"] | null | undefined
): boolean {
  return !!teamId && INTERNAL_COMP_TEAM_IDS.has(teamId as TeamId);
}
