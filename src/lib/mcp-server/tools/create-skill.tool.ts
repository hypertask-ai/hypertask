import { getCreateSkillBaseSchema } from '../validations/skill.validation';
import { SkillService } from '../lib/services/skill.service';
import { executeWithService } from '../utils/executeWithService';
import type { McpInvocationIdentity } from '../utils/invocation-idempotency';
import { TOOL_METADATA } from '../config/tool-metadata';

export const createSkillTool = {
  name: TOOL_METADATA.CREATE_SKILL.name,
  description: TOOL_METADATA.CREATE_SKILL.description,
  parameters: getCreateSkillBaseSchema(),
  execute: async (args: unknown, context: any, invocation?: McpInvocationIdentity) => {
    const validatedInput = args;
    return executeWithService(context, SkillService, (service) => service.createSkill(validatedInput, invocation), validatedInput);
  },
};
