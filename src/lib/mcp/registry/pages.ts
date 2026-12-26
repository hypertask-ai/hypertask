import { z } from 'zod';
import { createTaskIdentificationBaseSchema, ticketNumberSchema } from '../../mcp-server/validations/common/task-identification';
import { buildFieldError, type McpAllowedValue, type McpFieldErrorCode } from '../fieldError';
import { responseObject } from './list-fields';

const PAGE_CONTENT_MAX_LENGTH = 100_000;
const PAGE_TITLE_MAX_LENGTH = 500;
const PAGE_NOTE_MAX_LENGTH = 1_000;
const PAGE_SEARCH_QUERY_MAX_LENGTH = 200;
const PAGE_SEARCH_SNIPPET_LENGTH = 200;
const PAGE_TITLE_REST_MESSAGE = `title must be a non-empty string of at most ${PAGE_TITLE_MAX_LENGTH} characters`;

const pageFormatSchema = z.enum(['markdown', 'html']);
const pageRestContentTypeSchema = z.enum([...pageFormatSchema.options, 'html_canvas']);
const pageUpdateModeSchema = z.enum(['replace', 'append', 'prepend']);
const pageErrorCodes = ['invalid_field', 'missing_field', 'not_found'] satisfies readonly McpFieldErrorCode[];

export const pageIdentifierSchema = z.union([
  z.coerce.number().int().positive('id must be a positive integer or page publicId'),
  z.string().trim().min(1, 'id cannot be empty').max(100, 'id cannot exceed 100 characters'),
]);

const pageIdentifierFields = {
  id: pageIdentifierSchema.optional(),
  page_id: pageIdentifierSchema.optional(),
};

const positiveIntegerRestField = (field: string) =>
  z.custom<number>((value) => typeof value === 'number' && Number.isInteger(value) && value > 0, `${field} must be a positive integer`);

const positiveIntegerQueryField = (field: string) =>
  z.string()
    .refine((value) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0, `${field} must be a positive integer`)
    .transform(Number);

const ticketNumberRestField = z.string('ticket_number must be a non-empty string').trim().min(1, 'ticket_number must be a non-empty string');

export const pageIdentifierRestSchema = z.union([
  positiveIntegerRestField('id').transform((id) => ({ id })),
  z.string().trim().pipe(positiveIntegerQueryField('id')).transform((id) => ({ id })),
  z.string().trim().min(1).regex(/\D/).transform((publicId) => ({ publicId })),
]);

export function pageFieldError(error: Pick<z.ZodError, 'issues'>, input: object) {
  const [issue] = error.issues;
  const field = String(issue.path[0]);
  const code = (input as Record<string, unknown>)[field] === undefined ? 'missing_field' : 'invalid_field';
  if (issue.code !== 'invalid_value') return buildFieldError(code, field, issue.message);
  const advertised = issue.values.filter((value) => value !== 'html_canvas');
  return buildFieldError(code, field, `Invalid ${field}. Must be one of: ${advertised.join(', ')}`, issue.values as McpAllowedValue[]);
}

const pagesCreateRequestSchema = createTaskIdentificationBaseSchema()
  .extend({
    title: z.string().max(PAGE_TITLE_MAX_LENGTH, `title cannot exceed ${PAGE_TITLE_MAX_LENGTH} characters`).optional(),
    content: z.string().max(PAGE_CONTENT_MAX_LENGTH, `content cannot exceed ${PAGE_CONTENT_MAX_LENGTH} characters`),
    content_type: pageFormatSchema.default('markdown'),
    parent_page_id: z.coerce.number().int().positive('parent_page_id must be a positive integer').optional(),
  })
  .strict();

const pageCreateTaskRestSchema = z.object({
  task_id: positiveIntegerRestField('task_id').optional(),
  ticket_number: ticketNumberRestField.optional(),
  unique_index: positiveIntegerRestField('unique_index').optional(),
  project_id: positiveIntegerRestField('project_id').optional(),
} satisfies Partial<Record<keyof typeof pagesCreateRequestSchema.shape, z.ZodType>>);

const pagesCreateRestRequestSchema = z.object({
  content: z.string('content must be a string'),
  content_type: pageRestContentTypeSchema.nullish().transform((contentType) => contentType ?? 'markdown'),
  title: z.string('title must be a string').optional(),
  parent_page_id: positiveIntegerRestField('parent_page_id').optional(),
} satisfies Partial<Record<keyof typeof pagesCreateRequestSchema.shape, z.ZodType>>);

export const pagesCreateOperation = {
  method: 'POST',
  path: '/api/mcp/pages/create',
  request: pagesCreateRequestSchema,
  restTask: pageCreateTaskRestSchema,
  restRequest: pagesCreateRestRequestSchema,
  response: z.object({
    page: z.object({
      publicId: z.string(),
      id: z.number(),
      title: z.string(),
      version: z.number(),
      content_type: pageRestContentTypeSchema,
      url: z.string(),
    }),
    warnings: z.array(responseObject()).optional(),
  }),
  errorCodes: pageErrorCodes,
} as const;

const pagesGetRequestSchema = z.strictObject({
  ...pageIdentifierFields,
  format: pageFormatSchema.default('markdown'),
});

export const pagesGetOperation = {
  method: 'GET',
  path: '/api/mcp/pages/get',
  request: pagesGetRequestSchema,
  restRequest: pagesGetRequestSchema.pick({ format: true }).strip(),
  response: z.object({ page: responseObject() }),
  errorCodes: pageErrorCodes,
} as const;

const pagesUpdateRequestSchema = z.strictObject({
  ...pageIdentifierFields,
  title: z
    .string()
    .trim()
    .min(1, 'title cannot be empty')
    .max(PAGE_TITLE_MAX_LENGTH, `title cannot exceed ${PAGE_TITLE_MAX_LENGTH} characters`)
    .optional(),
  content: z.string().max(PAGE_CONTENT_MAX_LENGTH, `content cannot exceed ${PAGE_CONTENT_MAX_LENGTH} characters`).optional(),
  content_type: pageFormatSchema.default('markdown'),
  mode: pageUpdateModeSchema.default('replace'),
  if_version: z.coerce.number().int().positive('if_version must be a positive integer').optional(),
  note: z.string().max(PAGE_NOTE_MAX_LENGTH, `note cannot exceed ${PAGE_NOTE_MAX_LENGTH} characters`).optional(),
});

const pagesUpdateRestRequestSchema = z.object({
  title: z.string(PAGE_TITLE_REST_MESSAGE).max(PAGE_TITLE_MAX_LENGTH, PAGE_TITLE_REST_MESSAGE).trim().min(1, PAGE_TITLE_REST_MESSAGE).optional(),
  content: z.string('content must be a string').optional(),
  content_type: pageRestContentTypeSchema.nullish().transform((contentType) => contentType ?? undefined),
  mode: pageUpdateModeSchema.nullish().transform((mode) => mode ?? 'replace'),
  if_version: positiveIntegerRestField('if_version').optional(),
  note: z.string('note must be a string').optional(),
} satisfies Partial<Record<keyof typeof pagesUpdateRequestSchema.shape, z.ZodType>>);

export const pagesUpdateOperation = {
  method: 'POST',
  path: '/api/mcp/pages/update',
  request: pagesUpdateRequestSchema,
  restRequest: pagesUpdateRestRequestSchema,
  response: z.object({
    page: z.object({ publicId: z.string(), id: z.number(), title: z.string(), version: z.number(), url: z.string() }),
  }),
  errorCodes: pageErrorCodes,
} as const;

const pagesListRequestSchema = z.strictObject({
  task_id: z.coerce.number().int().positive('task_id must be a positive integer').optional(),
  ticket_number: ticketNumberSchema.optional(),
  unique_index: z.coerce.number().int().positive('unique_index must be a positive integer').optional(),
  project_id: z.coerce.number().int().positive('project_id must be a positive integer').optional(),
});

const pagesListRestRequestSchema = z.object({
  task_id: positiveIntegerQueryField('task_id').optional(),
  ticket_number: ticketNumberRestField.optional(),
  unique_index: positiveIntegerQueryField('unique_index').optional(),
  project_id: positiveIntegerQueryField('project_id').optional(),
} satisfies Record<keyof typeof pagesListRequestSchema.shape, z.ZodType>);

export const pagesListOperation = {
  method: 'GET',
  path: '/api/mcp/pages/list',
  request: pagesListRequestSchema,
  restRequest: pagesListRestRequestSchema,
  response: z.object({ pages: z.array(responseObject()) }),
  errorCodes: pageErrorCodes,
} as const;

const pagesSearchRequestSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1, 'query cannot be empty')
    .max(PAGE_SEARCH_QUERY_MAX_LENGTH, `query cannot exceed ${PAGE_SEARCH_QUERY_MAX_LENGTH} characters`),
});

export const pagesSearchOperation = {
  method: 'GET',
  path: '/api/mcp/pages/search',
  request: pagesSearchRequestSchema,
  restRequest: z.object({ q: pagesSearchRequestSchema.shape.query }),
  response: z.object({ pages: z.array(z.looseObject({ snippet: z.string().max(PAGE_SEARCH_SNIPPET_LENGTH) })) }),
  errorCodes: pageErrorCodes,
  queryMaxLength: PAGE_SEARCH_QUERY_MAX_LENGTH,
  snippetLength: PAGE_SEARCH_SNIPPET_LENGTH,
} as const;

const pageHistoryRequestSchema = z.strictObject({
  action: z.enum(['versions', 'restore', 'archive']),
  ...pageIdentifierFields,
  version_id: z.coerce
    .number()
    .int()
    .positive('version_id must be a positive integer')
    .optional()
    .describe('Required when action is restore.'),
});

export const pagesVersionsOperation = {
  method: 'GET',
  path: '/api/mcp/pages/versions',
  request: pageHistoryRequestSchema,
  response: z.object({ versions: z.array(responseObject()) }),
  errorCodes: pageErrorCodes,
} as const;

export const pagesRestoreOperation = {
  method: 'POST',
  path: '/api/mcp/pages/restore',
  request: pageHistoryRequestSchema,
  restRequest: z.object({ version_id: positiveIntegerRestField('version_id') }),
  response: z.object({ page: z.object({ publicId: z.string(), id: z.number(), version: z.number() }) }),
  errorCodes: pageErrorCodes,
} as const;

export const pagesArchiveOperation = {
  method: 'POST',
  path: '/api/mcp/pages/archive',
  request: pageHistoryRequestSchema,
  response: z.object({ ok: z.literal(true) }),
  errorCodes: pageErrorCodes,
} as const;
