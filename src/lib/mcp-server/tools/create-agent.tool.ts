import { getMcpExecutionContext } from "@/lib/mcp/operationContext";
import { TOOL_METADATA } from "../config/tool-metadata";
import { ManagementService } from "../lib/services/management.service";
import { executeWithService } from "../utils/executeWithService";
import type { McpInvocationIdentity } from "../utils/invocation-idempotency";
import { CreateAgentInputSchema } from "../validations/management.validation";

export const createAgentTool = {
  name: TOOL_METADATA.CREATE_AGENT.name,
  description: TOOL_METADATA.CREATE_AGENT.description,
  parameters: CreateAgentInputSchema,
  execute: (args: unknown, context: unknown, invocation?: McpInvocationIdentity) =>
    executeWithService(context, ManagementService, async (service, input) => {
      const userId =
        typeof context === "string" ? getMcpExecutionContext(context)?.user.id : undefined;
      const useBearerRoute = Boolean(userId);
      if (!CreateAgentInputSchema.parse(input).ensure) return service.createAgent(input, { useBearerRoute, invocation });
      return service.ensureAgent(input, { useBearerRoute, invocation });
    }, args),
};
