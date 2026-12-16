import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10388_BYOK_OPENAI_EMBEDDINGS_FLAG = "htpr-10388-byok-openai-embeddings";

export default {
  key: HTPR_10388_BYOK_OPENAI_EMBEDDINGS_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "On routes a team's own OpenAI BYOK key directly to the OpenAI embeddings endpoint instead of the Vercel AI Gateway so the key works, while gateway keys and platform keys keep using the gateway. Off restores routing every key through the gateway.",
  releaseRisk: {
    risk: "small",
    reason: "Only the embeddings endpoint and direct model name change for a team's own non-gateway key; the customer pays OpenAI directly, no credential is stored and the call count is unchanged.",
  },
} as const satisfies FeatureFlagDefinition;
