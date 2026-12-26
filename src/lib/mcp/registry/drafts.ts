import { z } from 'zod';
import { getConfig } from '@/lib/mcp-server/config/index';
import { createTaskIdentificationBaseSchema } from '@/lib/mcp-server/validations/common/task-identification';

const { commentTextMaxLength } = getConfig().limits;

export function isHtmlFormat(text: string): boolean {
  return /<[a-z][\s\S]*>/i.test(text.trim());
}

export const draftTypeSchema = z.enum(['comment', 'description'], 'draft_type must be "description" or "comment"');

const draftTypeWithDefaultSchema = draftTypeSchema
  .default('description')
  .describe("Type of draft: 'comment' for a comment draft, 'description' for a description draft");

const draftTextSchema = z
  .string()
  .max(commentTextMaxLength, `Draft text cannot exceed ${commentTextMaxLength} characters`);

export const draftsRequestSchema = createTaskIdentificationBaseSchema()
  .extend({
    action: z
      .enum(['create', 'list', 'update', 'publish', 'delete'])
      .default('create')
      .describe(
        "Operation: 'create' (requires task_id/ticket_number + text + optional draft_type), 'list' (requires task_id/ticket_number), 'update' (requires draft_id + text), 'publish' (requires draft_id), 'delete' (requires draft_id)"
      ),
    draft_id: z.coerce
      .number()
      .int()
      .positive('draft_id must be a positive integer')
      .optional()
      .describe('Draft ID. Required for update, publish, and delete.'),
    draft_type: draftTypeWithDefaultSchema.optional(),
    text: draftTextSchema.optional().describe('Draft text. Required for create and update. MUST be HTML format.'),
  })
  .strict();

export const draftsCreateRequestSchema = createTaskIdentificationBaseSchema()
  .extend({
    draft_type: draftTypeWithDefaultSchema,
    text: draftTextSchema
      .min(1, 'Draft text cannot be empty')
      .describe('Draft text. MUST be in HTML format (e.g., "<p>Text</p>" for paragraphs, "<br>" for line breaks).')
      .refine(isHtmlFormat, {
        message:
          'Draft text must be in HTML format. Use HTML tags like <p>Text</p> for paragraphs or <br> for line breaks. Plain text is not accepted.',
      }),
  })
  .strict();

type RequestField = keyof typeof draftsRequestSchema.shape;

const requiredTextMessage = 'text is required and must be a non-empty string';
const restDraftTextSchema = z
  .string(requiredTextMessage)
  .refine((text) => text.trim().length > 0, requiredTextMessage);

const uncheckedBodyValue = <T>() => z.custom<T | null>(() => true).optional();

const draftsCreateRestRequestSchema = z.object(
  {
    draft_type: draftTypeSchema,
    text: restDraftTextSchema,
    task_id: uncheckedBodyValue<number>(),
    ticket_number: uncheckedBodyValue<string>(),
    unique_index: uncheckedBodyValue<number>(),
    project_id: uncheckedBodyValue<number>(),
  } satisfies Partial<Record<RequestField, z.ZodType>>,
  'draft_type must be "description" or "comment"',
);

const parsedIntParam = z.string().optional().transform((value) => (value ? parseInt(value) : null));

const draftsListRestRequestSchema = z.object({
  task_id: parsedIntParam,
  ticket_number: z.string().transform((value) => value || undefined).optional(),
  unique_index: parsedIntParam.transform((value) => (Number.isNaN(value) ? null : value)),
  project_id: parsedIntParam,
} satisfies Partial<Record<RequestField, z.ZodType>>);

const draftsUpdateRestRequestSchema = z.object(
  { text: restDraftTextSchema } satisfies Partial<Record<RequestField, z.ZodType>>,
  requiredTextMessage,
);

const draftIdMessage = 'draft_id must be a positive integer';
const draftPathSchema = z.object({
  draft_id: z.coerce
    .string()
    .transform((value) => parseInt(value))
    .pipe(z.int(draftIdMessage).positive(draftIdMessage)),
});

const draftItemSchema = z.object({
  id: z.number(),
  taskId: z.number(),
  ticketNumber: z.string().optional(),
  draftType: z.string(),
  text: z.string(),
  status: z.string(),
  updatedAt: z.string(),
  createdBy: z.object({ id: z.number(), email: z.string(), displayName: z.string().optional() }).optional(),
});

const savedDraftResponseSchema = z.object({ success: z.boolean(), draft: draftItemSchema, message: z.string() });
const listDraftsResponseSchema = z.object({ success: z.boolean(), drafts: z.array(draftItemSchema) });
const draftMessageResponseSchema = z.object({ success: z.boolean(), message: z.string() });

export type DraftItem = z.infer<typeof draftItemSchema>;
export type CreateDraftResponse = z.infer<typeof savedDraftResponseSchema>;
export type UpdateDraftResponse = CreateDraftResponse;
export type ListDraftsResponse = z.infer<typeof listDraftsResponseSchema>;
export type DraftMessageResponse = z.infer<typeof draftMessageResponseSchema>;

export const draftsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/drafts',
  request: draftsRequestSchema,
  restRequest: draftsCreateRestRequestSchema,
  response: savedDraftResponseSchema,
} as const;

export const draftsListOperation = {
  method: 'GET',
  path: '/api/mcp/drafts',
  request: draftsRequestSchema,
  restRequest: draftsListRestRequestSchema,
  response: listDraftsResponseSchema,
} as const;

export const draftsUpdateOperation = {
  method: 'PATCH',
  path: '/api/mcp/drafts/{draft_id}',
  request: draftsRequestSchema,
  restPath: draftPathSchema,
  restRequest: draftsUpdateRestRequestSchema,
  response: savedDraftResponseSchema,
} as const;

export const draftsDeleteOperation = {
  method: 'DELETE',
  path: '/api/mcp/drafts/{draft_id}',
  request: draftsRequestSchema,
  restPath: draftPathSchema,
  response: draftMessageResponseSchema,
} as const;

export const draftsPublishOperation = {
  method: 'POST',
  path: '/api/mcp/drafts/{draft_id}/publish',
  request: draftsRequestSchema,
  restPath: draftPathSchema,
  response: draftMessageResponseSchema,
} as const;
