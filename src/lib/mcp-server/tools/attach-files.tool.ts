import { getAttachFilesBaseSchema } from '../validations/attachment.validation';
import { AttachmentService } from '../lib/services/attachment.service';
import { executeWithService } from '../utils/executeWithService';
import type { McpInvocationIdentity } from '../utils/invocation-idempotency';
import { TOOL_METADATA } from '../config/tool-metadata';
import { normalizeTaskInput } from '../utils/normalize-task-input';

const AttachFilesBaseSchema = getAttachFilesBaseSchema();

export const attachFilesTool = {
  name: TOOL_METADATA.ATTACH_FILES.name,
  description: TOOL_METADATA.ATTACH_FILES.description,
  parameters: AttachFilesBaseSchema,
  execute: async (args: unknown, context: any, invocation?: McpInvocationIdentity) => {
    const normalizedArgs = normalizeTaskInput((args || {}) as Record<string, any>);
    const validatedInput = normalizedArgs;

    return executeWithService(
      context,
      AttachmentService,
      (service) => service.attachFiles(validatedInput, invocation),
      validatedInput
    );
  },
};
