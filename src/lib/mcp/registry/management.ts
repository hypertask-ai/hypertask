import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import type { SectionListItem } from '@/lib/mcp/operations/projects/[projectId]/sections/operation';
import { withListQuerySchema } from '@/lib/mcp-server/validations/common/listQuery';
import { paginationSchema } from '@/lib/mcp-server/validations/common/pagination';
import { responseObject } from './list-fields';

const LABEL_NAME_MAX_LENGTH = 100;
const SECTION_TITLE_MAX_LENGTH = 200;

const idSchema = z.number().int().positive().max(DATABASE_INT_MAX);
const labelNameSchema = z.string().min(1).max(LABEL_NAME_MAX_LENGTH).describe('Label name');
const sectionTitleSchema = z.string().min(1).max(SECTION_TITLE_MAX_LENGTH);

const labelsListRequestSchema = withListQuerySchema(
  z.object({ project_id: z.coerce.number().int().positive('project_id must be a positive integer').max(DATABASE_INT_MAX, 'project_id must be a positive integer') }),
).merge(paginationSchema).strict();

export const labelsListOperation = {
  method: 'GET',
  path: '/api/mcp/projects/{project_id}/labels',
  request: labelsListRequestSchema,
  response: z.object({
    success: z.literal(true),
    projectId: z.number(),
    labels: z.array(responseObject<{ id: string; name: string }>()),
    nextCursor: z.string().nullable(),
  }),
} as const;

export type ListLabelsResponse = z.infer<typeof labelsListOperation.response>;

const labelsCreateRequestSchema = z.object({
  project_id: idSchema.describe('Project/board ID'),
  name: labelNameSchema,
}).strict();

export const labelsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/projects/{project_id}/labels',
  request: labelsCreateRequestSchema,
  restRequest: z.object({
    name: z.string().trim().pipe(labelNameSchema),
  } satisfies Partial<Record<keyof typeof labelsCreateRequestSchema.shape, z.ZodType>>),
  response: z.object({
    success: z.literal(true),
    label: z.object({ id: z.string(), name: z.string() }),
    message: z.string(),
  }),
} as const;

export function describeLabelNameIssue({ issues: [issue] }: z.ZodError, name: unknown) {
  if (!name || typeof name !== 'string') {
    return { message: 'name is required and must be a non-empty string', code: 'missing_field' };
  }
  return issue.code === 'too_big'
    ? { message: `name must not exceed ${LABEL_NAME_MAX_LENGTH} characters`, code: 'max_length_exceeded' }
    : { message: 'name must not be empty', code: 'invalid_value' };
}

const sectionsListRequestSchema = withListQuerySchema(
  z.object({ project_id: idSchema.optional(), board_id: idSchema.optional(), include_hidden: z.boolean().optional() }),
).merge(paginationSchema).strict();

export const sectionsListOperation = {
  method: 'GET',
  path: '/api/mcp/projects/{project_id}/sections',
  request: sectionsListRequestSchema,
  restRequest: z.object({
    include_hidden: z.string().nullable().transform((value) => value === 'true'),
  } satisfies Partial<Record<keyof typeof sectionsListRequestSchema.shape, z.ZodType>>),
  response: z.object({
    success: z.boolean(),
    sections: z.array(responseObject<SectionListItem>()),
    projectId: z.number(),
    nextCursor: z.string().nullish(),
  }),
} as const;

export type ListSectionsResponse = z.infer<typeof sectionsListOperation.response>;

const sectionsCreateRequestSchema = z.object({
  project_id: idSchema,
  title: sectionTitleSchema,
  after_section_id: idSchema.optional(),
}).strict();

export const sectionsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/projects/{project_id}/sections',
  request: sectionsCreateRequestSchema,
  restRequest: z.object({
    title: z.string().trim().pipe(sectionTitleSchema),
    after_section_id: z.unknown().transform((value) => (value == null ? undefined : typeof value === 'number' ? Math.trunc(value) : Number(String(value))))
      .pipe(z.number().int().positive().max(DATABASE_INT_MAX).optional()).optional(),
  } satisfies Partial<Record<keyof typeof sectionsCreateRequestSchema.shape, z.ZodType>>),
  response: z.object({
    success: z.literal(true),
    section: responseObject<SectionListItem>(),
    message: z.string().optional(),
  }),
} as const;

export type CreateSectionSuccessResponse = z.infer<typeof sectionsCreateOperation.response>;

export function describeSectionCreateIssue({ issues: [issue] }: z.ZodError) {
  if (issue.path[0] === 'after_section_id') {
    return { message: 'after_section_id must be a positive integer', field: 'after_section_id', code: 'invalid_type' };
  }
  return issue.code === 'too_big'
    ? { message: `title must be between 1 and ${SECTION_TITLE_MAX_LENGTH} characters`, field: 'title', code: 'invalid_length' }
    : { message: 'Missing required field: title', field: 'title', code: 'missing' };
}
