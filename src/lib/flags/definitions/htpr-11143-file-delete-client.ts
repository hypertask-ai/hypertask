import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11143_FILE_DELETE_CLIENT_FLAG = "htpr-11143-file-delete-client";

export default {
  key: HTPR_11143_FILE_DELETE_CLIENT_FLAG,
  kind: "improvement",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description: "On deletes an AI instruction file through the shared HTTP client, with its 30 second timeout and sign-in redirect. Off sends the same delete request with plain fetch.",
  releaseRisk: {
    risk: "none",
    highRisk: "data-deletion",
    reason: "Swaps the HTTP client that sends an existing delete request; the address and parameters stay the same.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "A client that sent the wrong file id or source address could permanently delete a different AI instruction file.",
    },
  },
} as const satisfies FeatureFlagDefinition;
