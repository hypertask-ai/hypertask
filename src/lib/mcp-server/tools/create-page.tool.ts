import { TOOL_METADATA } from '../config/tool-metadata';
import { PageService } from '../lib/services/page.service';
import { executeWithService } from '../utils/executeWithService';
import type { McpInvocationIdentity } from '../utils/invocation-idempotency';
import { getCreatePageInputSchema } from '../validations/page.validation';

export const createPageTool = {
  name: TOOL_METADATA.CREATE_PAGE.name,
  description: TOOL_METADATA.CREATE_PAGE.description,
  parameters: getCreatePageInputSchema(),
  execute: async (
    args: unknown,
    context: any,
    invocation?: McpInvocationIdentity
  ) => {
    return executeWithService(context, PageService, (service) => service.createPage(args, invocation), args);
  },
};
