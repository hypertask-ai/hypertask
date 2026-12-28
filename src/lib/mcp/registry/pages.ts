import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import { ticketNumberSchema } from '../../mcp-server/validations/common/task-identification';
import { buildFieldError } from '../fieldError';
import { responseObject } from './list-fields';

const PAGE_SEARCH_QUERY_MAX_LENGTH = 200;
const PAGE_SEARCH_SNIPPET_LENGTH = 200;

export const pageIdentifierSchema = z.union([
  z.coerce.number().int().positive('id must be a positive integer or page publicId').max(DATABASE_INT_MAX, 'id must be a positive integer or page publicId'),
  z.string().trim().min(1, 'id cannot be empty').max(100, 'id cannot exceed 100 characters'),
]);

export const pageIdentifierFields = {
  id: pageIdentifierSchema.optional(),
  page_id: pageIdentifierSchema.optional(),
};

const positiveIntegerQueryField = (field: string) =>
  z.string()
    .refine((value) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0, `${field} must be a positive integer`)
    .transform(Number);

export function pageFieldError(error: Pick<z.ZodError, 'issues'>, input: object) {
  const [issue] = error.issues;
  const field = String(issue.path[0]);
  const code = new Map(Object.entries(input)).get(field) === undefined ? 'missing_field' : 'invalid_field';
  if (issue.code !== 'invalid_value') return buildFieldError(code, field, issue.message);
  const allowed = issue.values.map(String);
  return buildFieldError(code, field, `Invalid ${field}. Must be one of: ${allowed.join(', ')}`, allowed);
}

const pagesGetRequestSchema = z.strictObject({
  ...pageIdentifierFields,
  format: z.enum(['markdown', 'html']).default('markdown'),
});

export const pagesGetOperation = {
  method: 'GET',
  path: '/api/mcp/pages/get',
  request: pagesGetRequestSchema,
  restRequest: z.object({ format: pagesGetRequestSchema.shape.format }),
  response: z.object({ page: responseObject() }),
} as const;

const pagesListRequestSchema = z.strictObject({
  task_id: z.coerce.number().int().positive('task_id must be a positive integer').max(DATABASE_INT_MAX, 'task_id must be a positive integer').optional(),
  ticket_number: ticketNumberSchema.optional(),
  unique_index: z.coerce.number().int().positive('unique_index must be a positive integer').max(DATABASE_INT_MAX, 'unique_index must be a positive integer').optional(),
  project_id: z.coerce.number().int().positive('project_id must be a positive integer').max(DATABASE_INT_MAX, 'project_id must be a positive integer').optional(),
});

export const pagesListOperation = {
  method: 'GET',
  path: '/api/mcp/pages/list',
  request: pagesListRequestSchema,
  restRequest: z.object({
    task_id: positiveIntegerQueryField('task_id').optional(),
    ticket_number: z.string().trim().min(1, 'ticket_number must be a non-empty string').optional(),
    unique_index: positiveIntegerQueryField('unique_index').optional(),
    project_id: positiveIntegerQueryField('project_id').optional(),
  } satisfies Record<keyof typeof pagesListRequestSchema.shape, z.ZodType>),
  response: z.object({ pages: z.array(responseObject()) }),
} as const;

const pagesSearchRequestSchema = z.strictObject({
  query: z.string().trim().min(1, 'query cannot be empty')
    .max(PAGE_SEARCH_QUERY_MAX_LENGTH, `query cannot exceed ${PAGE_SEARCH_QUERY_MAX_LENGTH} characters`),
});

export const pagesSearchOperation = {
  method: 'GET',
  path: '/api/mcp/pages/search',
  request: pagesSearchRequestSchema,
  restRequest: z.object({ q: pagesSearchRequestSchema.shape.query }),
  response: z.object({ pages: z.array(z.looseObject({ snippet: z.string().max(PAGE_SEARCH_SNIPPET_LENGTH) })) }),
  queryMaxLength: PAGE_SEARCH_QUERY_MAX_LENGTH,
  snippetLength: PAGE_SEARCH_SNIPPET_LENGTH,
} as const;

export const pagesRestoreOperation = {
  method: 'POST',
  path: '/api/mcp/pages/restore',
  request: z.strictObject({
    action: z.enum(['versions', 'restore', 'archive']),
    ...pageIdentifierFields,
    version_id: z.coerce.number().int().positive('version_id must be a positive integer').max(DATABASE_INT_MAX, 'version_id must be a positive integer').optional()
      .describe('Required when action is restore.'),
  }),
  restRequest: z.object({
    version_id: z.custom<number>(
      (value) => typeof value === 'number' && Number.isInteger(value) && value > 0,
      'version_id must be a positive integer',
    ),
  }),
  response: z.object({ page: z.object({ publicId: z.string(), id: z.number(), version: z.number() }) }),
} as const;
