import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9069_EMAIL_LAYOUT_FLAG = "htpr-9069-email-layout";

export default {
  key: HTPR_9069_EMAIL_LAYOUT_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Sign-in emails use the shared grey Hypertask layout with a plain heading, one grey button and a short Copy link instead of the raw long link. Off keeps the previous sign-in email.",
  releaseRisk: {
    risk: "small",
    highRisk: "customer-email",
    reason: "Changes the sign-in email sent to customers. Off restores the previous sign-in email HTML.",
    harmEvidence: {
      harm: "customer-email",
      scenario: "A person who asks to sign in receives this email at their address, so a bad template reaches every sign-in request until the flag is switched Off.",
    },
  },
} as const satisfies FeatureFlagDefinition;
