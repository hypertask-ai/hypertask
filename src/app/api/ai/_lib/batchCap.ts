import type { Team, User } from "@prisma/client";
import {
  aiAllowancePeriod,
  FREE_TEAM_AI_ALLOWANCE_USD,
  PAID_TEAM_AI_ALLOWANCE_USD,
} from "@/lib/aiAllowancePolicy";
import { teamIdSchema, userIdSchema } from "@/lib/ids";
import { getTeamGatewayFunding } from "@/app/api/ai/_lib/byokKeys";
import { resolveTeamAllowancePolicy } from "@/app/api/ai/_lib/planAllowancePolicy";
import { SharedAiAllowanceExceededError, teamAllowanceSnapshot } from "@/app/api/ai/_lib/sharedAllowance";

export async function assertBatchWithinTeamCap(args: {
  teamId: Team["id"];
  userId: User["id"];
  gatewayKey: string;
}) {
  const teamId = teamIdSchema.parse(args.teamId);
  const userId = userIdSchema.parse(args.userId);
  const funding = await getTeamGatewayFunding(
    { trustedTeamId: teamId },
    { includeProvenance: true },
  );
  if (!funding || funding.source === "customer" || funding.apiKey !== args.gatewayKey) {
    throw new Error("Batch dispatch requires a capped team gateway key");
  }
  const policy = await resolveTeamAllowancePolicy(teamId, funding.source);
  const allowanceUsd = policy.mode === "plan"
    ? policy.monthlyUsd
    : funding.source === "shared"
      ? FREE_TEAM_AI_ALLOWANCE_USD
      : PAID_TEAM_AI_ALLOWANCE_USD;
  const snapshot = await teamAllowanceSnapshot(teamId, allowanceUsd, policy, {
    userId,
    gatewayApiKey: funding.apiKey,
    fundingSource: funding.source,
  });
  if (!snapshot || snapshot.usedUsd >= snapshot.allowanceUsd) {
    throw new SharedAiAllowanceExceededError(aiAllowancePeriod().key);
  }
}
