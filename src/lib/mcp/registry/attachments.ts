import { z } from 'zod';
import { taskIdSchema } from '@/lib/ids';
import {
  MCP_ATTACHMENT_MAX_BASE64_INPUT_CHARACTERS,
  MCP_ATTACHMENT_MAX_FILES,
  isAllowedMime,
  normalizeMime,
} from '@/lib/mcp/attachments/constants';
import { hasUnpairedUtf16Surrogate } from '@/lib/mcp/attachments/filename';
import { createTaskIdentificationBaseSchema } from '@/lib/mcp-server/validations/common/task-identification';

function isHttpUrlWithoutCredentials(value: string) {
  if (!URL.canParse(value)) return false;
  const { protocol, username, password } = new URL(value);
  return (protocol === 'http:' || protocol === 'https:') && !username && !password;
}

export const attachmentFileFieldsSchema = z.strictObject({
  filename: z.string().trim().min(1).max(255)
    .refine((name) => !hasUnpairedUtf16Surrogate(name), { message: 'filename must be valid Unicode' })
    .refine((name) => !name.includes('/') && !name.includes('\\') && !name.includes('..'), {
      message: 'filename must not contain path segments',
    }),
  content_type: z.string().min(1).max(128)
    .refine((value) => isAllowedMime(normalizeMime(value)), { message: 'content_type is not supported for attachments' }),
  data: z.string().min(1).max(MCP_ATTACHMENT_MAX_BASE64_INPUT_CHARACTERS).optional()
    .describe('Base64-encoded raw file bytes (not data URLs)'),
  url: z.string().min(1).max(4096)
    .refine(isHttpUrlWithoutCredentials, { message: 'url must be a valid HTTP(S) URL without credentials' })
    .optional().describe('HTTP(S) URL of the file; backend may fetch and store'),
});

const attachmentsUploadFieldsSchema = createTaskIdentificationBaseSchema().extend({
  comment_id: z.coerce.number().int().positive().optional(),
  inline_images: z.boolean().optional().describe("Images embed inline by default. Set false only for an explicit attachment only or link only request."),
  files: z.array(attachmentFileFieldsSchema).min(1).max(MCP_ATTACHMENT_MAX_FILES),
});

const nullableIdSchema = (message: string) => z.number(message)
  .refine((value) => Number.isInteger(value) && value >= 1, message)
  .nullish()
  .transform((value) => value ?? undefined);

const attachmentsUploadRestRequestSchema = z.object({
  task_id: nullableIdSchema('task_id must be a positive integer'),
  ticket_number: z.unknown().optional()
    .transform((value) => String(value ?? '').trim() || undefined)
    .pipe(z.string().regex(/^[a-zA-Z0-9_-]+$/, 'Invalid ticket_number format').optional()),
  unique_index: nullableIdSchema('unique_index must be a positive integer'),
  project_id: nullableIdSchema('project_id must be a positive integer'),
  comment_id: nullableIdSchema('comment_id must be a positive integer when provided'),
  files: z.array(z.unknown(), 'files must be a non-empty array')
    .min(1, 'files must contain at least one item')
    .max(MCP_ATTACHMENT_MAX_FILES, `At most ${MCP_ATTACHMENT_MAX_FILES} files per request`),
  inline_images: z.boolean('inline_images must be a boolean').optional(),
} satisfies Record<Exclude<keyof typeof attachmentsUploadFieldsSchema.shape, 'id'>, z.ZodType>);

export const attachmentsUploadOperation = {
  method: 'POST',
  path: '/api/mcp/tasks/attachments',
  requestFields: attachmentsUploadFieldsSchema,
  restRequest: attachmentsUploadRestRequestSchema,
  response: z.object({
    success: z.literal(true),
    attachment_status: z.literal('complete'),
    attachments: z.array(z.object({
      id: z.number(),
      fileName: z.string(),
      fileType: z.string(),
      fileSize: z.number().optional(),
      url: z.string(),
    })),
  }),
} as const;

export const attachmentsDownloadOperation = {
  method: 'GET',
  path: '/api/mcp/tasks/attachments',
  restRequest: z.object({
    task_id: z.coerce.number().pipe(taskIdSchema),
    attachment_id: z.coerce.number().int().positive(),
  }),
} as const;
