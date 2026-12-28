import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11160_REAL_USER_LOOKUP_ERRORS_FLAG = "htpr-11160-real-user-lookup-errors";

export default {
  key: HTPR_11160_REAL_USER_LOOKUP_ERRORS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description: "On stops a task or board change when the signed-in user cannot be loaded, instead of saving it under a nameless placeholder user. Off restores the placeholder user.",
  releaseRisk: {
    risk: "small",
    reason: "Only changes what happens when the signed-in user lookup fails or finds no row; healthy lookups never read the flag.",
  },
} as const satisfies FeatureFlagDefinition;
