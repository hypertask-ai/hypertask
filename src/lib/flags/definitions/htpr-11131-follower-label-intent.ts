import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11131_FOLLOWER_LABEL_INTENT_FLAG = "htpr-11131-follower-label-intent";

export default {
  key: HTPR_11131_FOLLOWER_LABEL_INTENT_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description: "Adds the mentioned person as follower, signs it as the signed-in user and requires access to the ticket's board. Off restores the old follower route, which follows the caller. Label writes are not behind this flag.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Takes the acting user from the session and checks board access before adding a follower. No new screens and no data changes.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "A signed-in person posts another person's id as mentionById and adds or notifies an agent on a board they cannot open, in that person's name.",
    },
  },
} as const satisfies FeatureFlagDefinition;
