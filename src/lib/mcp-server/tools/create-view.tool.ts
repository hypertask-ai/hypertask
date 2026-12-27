import { getCreateViewInputSchema } from '../validations/view.validation';
import { ViewService } from '../lib/services/view.service';
import { executeWithService } from '../utils/executeWithService';
import type { McpInvocationIdentity } from '../utils/invocation-idempotency';
import { TOOL_METADATA } from '../config/tool-metadata';

export const createViewTool = {
  name: TOOL_METADATA.CREATE_VIEW.name,
  description: TOOL_METADATA.CREATE_VIEW.description,
  parameters: getCreateViewInputSchema(),
  execute: async (args: unknown, context: any, invocation?: McpInvocationIdentity) => {
    return executeWithService(context, ViewService, (service) => service.createView(args, invocation), args);
  },
};
