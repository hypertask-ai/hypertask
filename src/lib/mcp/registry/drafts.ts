import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import { parseInt32Id } from '@/lib/mcp/parseInt32Id';
import { getConfig } from '@/lib/mcp-server/config/index';
import { createTaskIdentificationBaseSchema } from '@/lib/mcp-server/validations/common/task-identification';
import { responseObject } from './list-fields';
import { positiveIdParam } from './rest-fields';

const { commentTextMaxLength } = getConfig().limits;

export function isHtmlFormat(text: string): boolean {
  return /<[a-z][\s\S]*>/i.test(text.trim());
}

const draftTypeMessage = 'draft_type must be "description" or "comment"';
const draftTypeSchema = z.enum(['comment', 'description'], draftTypeMessage);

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
      .max(DATABASE_INT_MAX, 'draft_id must be a positive integer')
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

const draftTaskFields = { action: true, id: true, task_id: true, ticket_number: true, unique_index: true, project_id: true } as const;

export const draftsActionSchemas = {
  create: draftsRequestSchema.pick({ ...draftTaskFields, draft_type: true, text: true }),
  list: draftsRequestSchema.pick(draftTaskFields),
  update: draftsRequestSchema.pick({ action: true, draft_id: true, text: true }),
  publish: draftsRequestSchema.pick({ action: true, draft_id: true }),
  delete: draftsRequestSchema.pick({ action: true, draft_id: true }),
};

type RequestField = keyof typeof draftsRequestSchema.shape;

const requiredTextMessage = 'text is required and must be a non-empty string';
const restDraftTextSchema = z
  .string(requiredTextMessage)
  .refine((text) => text.trim().length > 0, requiredTextMessage);

const isAbsent = (value: unknown) => value === undefined || value === null;

const bodyIdParam = (name: string) =>
  z
    .custom<number | null>(
      (value) => isAbsent(value) || (typeof value === 'number' && parseInt32Id(value) !== null),
      `${name} must be a positive integer no larger than ${DATABASE_INT_MAX}`,
    )
    .optional();

const bodyTicketNumber = z
  .custom<string | null>(
    (value) => isAbsent(value) || (typeof value === 'string' && !value.includes('\0')),
    'ticket_number must be a string without NUL characters',
  )
  .optional();

const draftsCreateRestRequestSchema = z.object(
  {
    draft_type: draftTypeSchema,
    text: restDraftTextSchema,
    task_id: bodyIdParam('task_id'),
    ticket_number: bodyTicketNumber,
    unique_index: bodyIdParam('unique_index'),
    project_id: bodyIdParam('project_id'),
  } satisfies Partial<Record<RequestField, z.ZodType>>,
  draftTypeMessage,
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
  draft_id: z.coerce.string().pipe(positiveIdParam(draftIdMessage)),
});

const savedDraftResponseSchema = z.object({ success: z.literal(true), draft: responseObject(), message: z.string() });
const draftMessageResponseSchema = z.object({ success: z.literal(true), message: z.string() });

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
  response: z.object({ success: z.literal(true), drafts: z.array(responseObject()) }),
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
