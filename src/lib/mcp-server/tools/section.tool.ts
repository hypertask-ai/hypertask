import { getMcpExecutionContext } from '@/lib/mcp/operationContext';
import { getSectionCrudBaseSchema } from '../validations/project.validation';
import { TOOL_METADATA } from '../config/tool-metadata';
import { executeWithService } from '../utils/executeWithService';
import type { McpInvocationIdentity } from '../utils/invocation-idempotency';
import { SectionService } from '../lib/services/section.service';

export const sectionTool = {
  name: TOOL_METADATA.SECTION_CRUD.name,
  description: TOOL_METADATA.SECTION_CRUD.description,
  parameters: getSectionCrudBaseSchema(),
  execute: async (args: unknown, context: unknown, invocation?: McpInvocationIdentity) => {
    const validatedInput = args;
    const userId = typeof context === 'string' ? getMcpExecutionContext(context)?.user.id : undefined;
    const roleEnabled = Boolean(userId);
    return executeWithService(
      context,
      SectionService,
      (service, input: unknown) => service.manageSection(input, { roleEnabled, invocation }),
      validatedInput
    );
  },
};
