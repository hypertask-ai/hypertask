import type { TeamId, UserId } from "@/lib/ids";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9861_INTERNAL_COMP_ANTHROPIC_FIRST_FLAG } from "@/lib/flags/definitions/htpr-9861-internal-comp-anthropic-first";
import { isInternalCompTeam } from "@/lib/internalCompTeams";

export async function internalCompAnthropicFirstEnabled(teamId: TeamId | null | undefined, userId: UserId = 0 as UserId) {
  if (!isInternalCompTeam(teamId)) return false;
  if (!(await isFeatureEnabled(HTPR_9861_INTERNAL_COMP_ANTHROPIC_FIRST_FLAG, userId))) return false;
  return true;
}
