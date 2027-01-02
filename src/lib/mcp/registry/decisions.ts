import { z } from 'zod';
import { getDecisionRequestCrudBaseSchema, MAX_OPTION_LENGTH, MAX_OPTIONS, MAX_QUESTION_LENGTH, MIN_OPTIONS } from '@/lib/mcp-server/validations/decision-request.validation';
import { positiveIdParam } from './rest-fields';

const decisionsRequestSchema = getDecisionRequestCrudBaseSchema();
const requestFields = decisionsRequestSchema.shape;
const decisionTaskFields = { action: true, id: true, task_id: true, ticket_number: true, unique_index: true, project_id: true } as const;
const decisionFields = { action: true, decision_request_id: true } as const;

export const decisionsActionSchemas = {
  create: decisionsRequestSchema.pick({ ...decisionTaskFields, question: true, options: true }),
  list: decisionsRequestSchema.pick({ ...decisionTaskFields, status: true }),
  get: decisionsRequestSchema.pick(decisionFields),
  answer: decisionsRequestSchema.pick({ ...decisionFields, selected_option: true, note: true }),
  cancel: decisionsRequestSchema.pick(decisionFields),
};

const decisionStatusSchema = z.enum(requestFields.status.unwrap().options, 'status must be pending, answered, or cancelled');

type RequestField = keyof typeof requestFields;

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

const restOptionSchema = z
  .string('each option must be a non-empty string')
  .trim()
  .min(1, 'each option must be a non-empty string')
  .max(MAX_OPTION_LENGTH, `each option may be at most ${MAX_OPTION_LENGTH} characters`);

const restOptionsSchema = z
  .array(z.unknown(), 'options must be an array of strings')
  .min(MIN_OPTIONS, optionCountMessage)
  .max(MAX_OPTIONS, optionCountMessage)
  .pipe(z.array(restOptionSchema).refine((options) => new Set(options).size === options.length, 'options must not contain duplicates'));

const decisionsCreateRestRequestSchema = z.object({
  question: z.string('question is required').trim().min(1, 'question is required')
    .max(MAX_QUESTION_LENGTH, `question may be at most ${MAX_QUESTION_LENGTH} characters`),
  options: restOptionsSchema,
} satisfies Partial<Record<RequestField, z.ZodType>>);

const decisionsListRestRequestSchema = z.object({
  status: z.string().transform((value) => value.trim().toLowerCase()).pipe(decisionStatusSchema).optional(),
} satisfies Partial<Record<RequestField, z.ZodType>>);

const decisionsResolveRestRequestSchema = z.object({
  action: requestFields.action.unwrap().extract(['answer', 'cancel'], 'action must be answer or cancel'),
  selected_option: z.string('selected_option is required').trim().min(1, 'selected_option is required'),
  note: z.string('note must be a string').nullish().transform((value) => value?.trim() ?? null),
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
