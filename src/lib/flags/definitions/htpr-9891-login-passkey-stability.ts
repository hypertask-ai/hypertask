import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9891_LOGIN_PASSKEY_STABILITY_FLAG = "htpr-9891-login-passkey-stability";

export default {
  key: HTPR_9891_LOGIN_PASSKEY_STABILITY_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-03",
  description:
    "Shows the passkey sign-in button from the first paint on the login page, so the Google and email buttons no longer jump when it appears on slow networks.",
  releaseRisk: {
    risk: "small",
    reason: "Only changes when the existing passkey button first renders; sign-in flows, data and permissions are unchanged.",
  },
} as const satisfies FeatureFlagDefinition;
