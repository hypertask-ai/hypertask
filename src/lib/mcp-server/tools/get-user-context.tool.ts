import { userContextOperation } from '@/lib/mcp/registry/user';
import { ContextService } from '../lib/services/context.service';
import { executeWithService } from '../utils/executeWithService';
import { TOOL_METADATA } from '../config/tool-metadata';

export const getUserContextTool = {
  name: TOOL_METADATA.GET_USER_CONTEXT.name,
  description: TOOL_METADATA.GET_USER_CONTEXT.description,
  parameters: userContextOperation.request,
  execute: async (_args: unknown, context: any) => {
    return executeWithService(
      context,
      ContextService,
      async (service) => {
        return await service.getUserContext();
      },
      undefined
    );
  },
};
