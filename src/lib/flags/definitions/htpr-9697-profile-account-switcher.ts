import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9697_PROFILE_ACCOUNT_SWITCHER_FLAG = "htpr-9697-profile-account-switcher";

export default {
  key: HTPR_9697_PROFILE_ACCOUNT_SWITCHER_FLAG,
  kind: "improvement",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-01",
  description: "On the phone, the profile picture in the top bar opens the account switcher instead of Settings. Settings stays reachable from Commands and the side menu.",
  releaseRisk: {
    risk: "small",
    reason: "Only changes what one header button opens. Flag Off opens Settings as before.",
  },
} as const satisfies FeatureFlagDefinition;
