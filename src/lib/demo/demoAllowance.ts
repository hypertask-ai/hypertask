import { wrapLanguageModel, type LanguageModel } from "ai";
import {
  createSharedAllowanceMiddleware,
  estimateReservationMicroUsd,
  modelCostUsd,
  modelPricing,
  reservePlanAllowance,
  settlePlanAllowance,
} from "@/app/api/ai/_lib/sharedAllowance";
import {
  FREE_TEAM_AI_ALLOWANCE_USD,
  FREE_TEAM_DAILY_AI_ALLOWANCE_USD,
  type TeamAllowancePolicy,
} from "@/lib/aiAllowancePolicy";
import type { TeamId } from "@/lib/ids";

export const demoCapsEnabled = () => Promise.resolve(true);

const GUEST_POLICY: TeamAllowancePolicy = {
  mode: "plan",
  monthlyUsd: FREE_TEAM_AI_ALLOWANCE_USD,
  dailyUsd: FREE_TEAM_DAILY_AI_ALLOWANCE_USD,
  demoGlobal: true,
};

export function cappedDemoModel(model: Exclude<LanguageModel, string>, modelSlug: string, gatewayApiKey: string, teamId?: TeamId | string) {
  return wrapLanguageModel({
    model,
    middleware: teamId ? createSharedAllowanceMiddleware({
      allowanceUsd: GUEST_POLICY.monthlyUsd,
      gatewayApiKey,
      fundingSource: "demo",
      modelSlug,
      resolvePolicy: async () => GUEST_POLICY,
    }) : {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate, params }) => {
        const pricing = await modelPricing(modelSlug);
        const amountUsd = estimateReservationMicroUsd({ ...params, pricing }) / 1_000_000;
        const reservation = await reservePlanAllowance({ policy: GUEST_POLICY, gatewayApiKey, fundingSource: "demo", amountUsd });
        let actualUsd = amountUsd;
        try {
          const result = await doGenerate();
          const input = result.usage.inputTokens.total;
          const output = result.usage.outputTokens.total;
          if (Number.isFinite(input) && Number.isFinite(output)) {
            actualUsd = modelCostUsd(pricing, input!, output!, result.usage.inputTokens.cacheRead, result.usage.inputTokens.cacheWrite);
          }
          return result;
        } finally {
          await settlePlanAllowance(reservation, actualUsd);
        }
      },
    },
  });
}
