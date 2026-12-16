import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10378_STALE_AGENT_RUN_CLEANUP_FLAG = "htpr-10378-stale-agent-run-cleanup";

export default {
  key: HTPR_10378_STALE_AGENT_RUN_CLEANUP_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-16",
  defaultMode: "OWNER_AND_QA",
  description: "On closes stale agent task runs, expired runs on released tickets, and revoked agents' runs and leases, so tickets stay pickable. Off keeps those runs open.",
  releaseRisk: {
    risk: "small",
    highRisk: "data-deletion",
    reason: "Closes agent task runs to STOPPED and deletes live task leases for revoked agents.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "Closing a live agent run to STOPPED or deleting a working agent's task lease frees its ticket, so a second agent picks it up and overwrites the first agent's work.",
    },
  },
} as const satisfies FeatureFlagDefinition;
