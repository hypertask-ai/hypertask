import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9861_INTERNAL_COMP_ANTHROPIC_FIRST_FLAG } from "@/lib/flags/definitions/htpr-9861-internal-comp-anthropic-first";
import { isInternalCompTeam } from "@/lib/internalCompTeams";

export async function internalCompAnthropicFirstEnabled(teamId: string | null | undefined, userId = 0) {
  if (!isInternalCompTeam(teamId)) return false;
  if (!(await isFeatureEnabled(HTPR_9861_INTERNAL_COMP_ANTHROPIC_FIRST_FLAG, userId))) return false;
  return true;
}
