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
  actionParameters: {
    list: getSectionCrudBaseSchema().omit({
      section_id: true, title: true, after_section_id: true, move_after_section_id: true, is_done: true, auto_assign: true, include_tasks: true,
    }),
  },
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
