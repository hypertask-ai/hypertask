import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9955_HEADLESS_AGENT_LOGIN_FLAG = "htpr-9955-headless-agent-login";

export default {
  key: HTPR_9955_HEADLESS_AGENT_LOGIN_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "An agent on a headless server runs hypertask login, prints one approval link, and gets its own board login after the owner approves it in the browser.",
  releaseRisk: {
    risk: "small",
    reason: "Adds a link-started path to the existing agent sign-in: the owner still approves each agent in the browser and picks the one board it gets.",
    highRisk: "access",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "Someone sends an owner an approval link for an agent they control; if the owner approves it, that agent can read and change the board the owner picked.",
    },
  },
} as const satisfies FeatureFlagDefinition;
