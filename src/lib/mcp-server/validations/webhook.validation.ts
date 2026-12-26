import { z } from "zod";
import { agentWebhookRequestSchema } from "@/lib/mcp/registry/webhooks";

export const AgentWebhookInputSchema = agentWebhookRequestSchema;

export function getAgentWebhookInputSchema() {
  return AgentWebhookInputSchema;
}

export type AgentWebhookInput = z.infer<typeof AgentWebhookInputSchema>;

export const AgentWebhookExecutionSchema = AgentWebhookInputSchema.superRefine(
  (input, ctx) => {
    if (input.action === "replay" && !input.delivery_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["delivery_id"],
        message: "delivery_id is required for replay",
      });
    }
  },
);
