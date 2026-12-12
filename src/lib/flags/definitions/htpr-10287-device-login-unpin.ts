import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10287_DEVICE_LOGIN_UNPIN_FLAG = "htpr-10287-device-login-unpin";

export default {
  key: HTPR_10287_DEVICE_LOGIN_UNPIN_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-12",
  description: "On stops a browser-approved CLI login from team-locking its agent: the agent is issued with no team pin and a device-paired agent keeps working after joining a second team's board. Off restores the starter-team pin and the one-team credential check.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "A device-paired agent drops its one-team credential pin but keeps its owner and board checks, while team-scoped management keys stay locked to their team.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "Unpinning the wrong agent would let a management-key agent reach a board in another team its human does not own.",
    },
  },
} as const satisfies FeatureFlagDefinition;
