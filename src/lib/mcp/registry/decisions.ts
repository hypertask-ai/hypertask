import { z } from 'zod';
import { createTaskIdentificationBaseSchema } from '@/lib/mcp-server/validations/common/task-identification';
import { positiveIdParam } from './rest-fields';

const MAX_QUESTION_LENGTH = 2000;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;
const MAX_OPTION_LENGTH = 200;

export const decisionActionSchema = z.enum(['create', 'list', 'get', 'answer', 'cancel']);
export const decisionStatusSchema = z.enum(['pending', 'answered', 'cancelled'], 'status must be pending, answered, or cancelled');

export const decisionsRequestSchema = createTaskIdentificationBaseSchema()
  .extend({
    action: decisionActionSchema
      .default('create')
      .describe(
        "Operation: 'create' and 'list' require a task identifier; 'get', 'answer', and 'cancel' require decision_request_id"
      ),
    decision_request_id: z.coerce
      .number()
      .int()
      .positive('decision_request_id must be a positive integer')
      .optional()
      .describe('Decision request ID. Required for get, answer, and cancel.'),
    question: z
      .string()
      .max(MAX_QUESTION_LENGTH, `question cannot exceed ${MAX_QUESTION_LENGTH} characters`)
      .optional()
      .describe('Question for the human. Required for create.'),
    options: z
      .array(z.string().max(MAX_OPTION_LENGTH, `each option cannot exceed ${MAX_OPTION_LENGTH} characters`))
      .min(MIN_OPTIONS, `options must contain at least ${MIN_OPTIONS} items`)
      .max(MAX_OPTIONS, `options cannot contain more than ${MAX_OPTIONS} items`)
      .optional()
      .describe('Distinct choices for the human. Required for create.'),
    status: decisionStatusSchema.optional().describe('Optional status filter for list.'),
    selected_option: z
      .string()
      .max(MAX_OPTION_LENGTH, `selected_option cannot exceed ${MAX_OPTION_LENGTH} characters`)
      .optional()
      .describe('Exact option to select. Required for answer.'),
    note: z.string('note must be a string').optional().describe('Optional human note supplied with an answer.'),
  })
  .strict();

type RequestField = keyof typeof decisionsRequestSchema.shape;

const lenientBodyId = z.int().positive().nullable().catch(null);

const restTaskBodySchema = z.object({
  task_id: lenientBodyId,
  ticket_number: z.string().trim().min(1).nullable().catch(null),
  project_id: lenientBodyId,
  unique_index: lenientBodyId,
} satisfies Partial<Record<RequestField, z.ZodType>>);

const restTaskQuerySchema = z.object({
  task_id: positiveIdParam('task_id must be a positive integer').optional(),
  project_id: positiveIdParam('project_id must be a positive integer').optional(),
  unique_index: positiveIdParam('unique_index must be a positive integer').optional(),
  ticket_number: z.string().transform((value) => value.trim() || undefined).optional(),
} satisfies Partial<Record<RequestField, z.ZodType>>);

const optionCountMessage = `options must contain between ${MIN_OPTIONS} and ${MAX_OPTIONS} items`;

const restOptionsSchema = z
  .array(z.unknown(), 'options must be an array of strings')
  .min(MIN_OPTIONS, optionCountMessage)
  .max(MAX_OPTIONS, optionCountMessage)
  .pipe(
    z
      .array(
        z
          .string('each option must be a non-empty string')
          .trim()
          .min(1, 'each option must be a non-empty string')
          .max(MAX_OPTION_LENGTH, `each option may be at most ${MAX_OPTION_LENGTH} characters`)
      )
      .refine((options) => new Set(options).size === options.length, 'options must not contain duplicates')
  );

const decisionsCreateRestRequestSchema = z.object({
  question: z
    .string('question is required')
    .trim()
    .min(1, 'question is required')
    .max(MAX_QUESTION_LENGTH, `question may be at most ${MAX_QUESTION_LENGTH} characters`),
  options: restOptionsSchema,
} satisfies Partial<Record<RequestField, z.ZodType>>);

const decisionsListRestRequestSchema = z.object({
  status: z
    .string()
    .transform((value) => value.trim().toLowerCase())
    .pipe(decisionStatusSchema)
    .optional(),
} satisfies Partial<Record<RequestField, z.ZodType>>);

const decisionsResolveRestRequestSchema = z.object({
  action: decisionActionSchema.extract(['answer', 'cancel'], 'action must be answer or cancel'),
  selected_option: z.string('selected_option is required').trim().min(1, 'selected_option is required'),
  note: decisionsRequestSchema.shape.note.nullable().transform((value) => value?.trim() ?? null),
} satisfies Partial<Record<RequestField, z.ZodType>>);

const decisionPathSchema = z.object({ id: positiveIdParam('id must be a positive integer') });

const decisionRequestSchema = z.object({
  id: z.number(),
  taskId: z.number(),
  question: z.string(),
  options: z.array(z.string()),
  status: decisionStatusSchema,
  answer: z.string().nullable(),
  answerNote: z.string().nullable(),
  createdAt: z.string(),
  answeredAt: z.string().nullable(),
  commentId: z.number().nullable(),
});

const oneDecisionResponseSchema = z.object({ success: z.literal(true), decision_request: decisionRequestSchema });

export const decisionsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/decisions',
  request: decisionsRequestSchema,
  restTask: restTaskBodySchema,
  restRequest: decisionsCreateRestRequestSchema,
  response: oneDecisionResponseSchema.extend({ comment_id: z.number() }),
} as const;

export const decisionsListOperation = {
  method: 'GET',
  path: '/api/mcp/decisions',
  request: decisionsRequestSchema,
  restTask: restTaskQuerySchema,
  restRequest: decisionsListRestRequestSchema,
  response: z.object({ success: z.literal(true), decision_requests: z.array(decisionRequestSchema) }),
} as const;

export const decisionsGetOperation = {
  method: 'GET',
  path: '/api/mcp/decisions/{id}',
  request: decisionsRequestSchema,
  restPath: decisionPathSchema,
  response: oneDecisionResponseSchema,
} as const;

export const decisionsResolveOperation = {
  method: 'PATCH',
  path: '/api/mcp/decisions/{id}',
  request: decisionsRequestSchema,
  restPath: decisionPathSchema,
  restRequest: decisionsResolveRestRequestSchema,
  response: oneDecisionResponseSchema,
} as const;
