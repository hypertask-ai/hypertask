import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10181_FIGMA_CARDS_OPEN_FLAG = "htpr-10181-figma-cards-open";

export default {
  key: HTPR_10181_FIGMA_CARDS_OPEN_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-15",
  description: "Figma cards open the Figma file from the card header, title, preview image and Open in Figma link, and read-only descriptions, comments and standalone Figma file links hydrate as cards. Off keeps the current card controls and raw embeds.",
  releaseRisk: {
    risk: "small",
    reason: "Only Figma card and link interactions behind https Figma URL validation change; Off restores the current card and raw embed rendering.",
  },
} as const satisfies FeatureFlagDefinition;
