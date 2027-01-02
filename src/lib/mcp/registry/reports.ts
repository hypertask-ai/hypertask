import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import { VELOCITY_RANGES } from '@/lib/velocity';
import { REPORT_BODY_MAX, REPORT_CAPABILITIES, REPORT_SLUG_RE } from '@/utils/controllers/reports/reportLimits';
import { responseObject } from './list-fields';
import { blankAsMissing, databaseIdRange } from './list-params';

const REPORT_SLUG_MAX_LENGTH = 64;
const REPORT_TITLE_MAX_LENGTH = 200;
const projectIdMessage = 'project_id must be a positive integer';
const emptySlugMessage = 'slug must be a non-empty string';

const velocityRangeKeys = VELOCITY_RANGES.map(({ key }) => key);
const velocityRangeSchema = z.enum(velocityRangeKeys, `range must be one of ${velocityRangeKeys.join(', ')}`).optional();

export const reportsRequestSchema = z.strictObject({
  action: z.enum(['list', 'get', 'velocity', 'status_update', 'create', 'update', 'delete']),
  range: velocityRangeSchema,
  project_id: z.coerce.number().int().positive(projectIdMessage).max(DATABASE_INT_MAX, projectIdMessage).optional(),
  slug: z
    .string()
    .max(REPORT_SLUG_MAX_LENGTH, `slug cannot exceed ${REPORT_SLUG_MAX_LENGTH} characters`)
    .regex(REPORT_SLUG_RE, 'slug must contain only lowercase letters, numbers, and single dashes')
    .optional(),
  title: z
    .string()
    .trim()
    .min(1, 'title cannot be empty')
    .max(REPORT_TITLE_MAX_LENGTH, `title cannot exceed ${REPORT_TITLE_MAX_LENGTH} characters`)
    .optional(),
  description: z.string().nullable().optional(),
  body_html: z
    .string()
    .max(REPORT_BODY_MAX, `body_html cannot exceed ${REPORT_BODY_MAX} characters. ${REPORT_CAPABILITIES}`)
    .optional(),
});

const reportFields = { action: true, project_id: true, slug: true, title: true, description: true, body_html: true } as const;

export const reportsActionSchemas = {
  list: reportsRequestSchema.pick({ action: true, project_id: true }),
  get: reportsRequestSchema.pick({ action: true, project_id: true, slug: true }),
  velocity: reportsRequestSchema.pick({ action: true, project_id: true, range: true }),
  status_update: reportsRequestSchema.pick({ action: true, project_id: true, range: true }),
  create: reportsRequestSchema.pick(reportFields),
  update: reportsRequestSchema.pick(reportFields),
  delete: reportsRequestSchema.pick({ action: true, project_id: true, slug: true }),
};

type RestFields = Partial<Record<keyof typeof reportsRequestSchema.shape, z.ZodType>>;

const projectIdParam = z
  .string(projectIdMessage)
  .regex(/^\d+$/, projectIdMessage)
  .transform(Number)
  .pipe(z.int(projectIdMessage).positive(projectIdMessage).refine(...databaseIdRange('project_id')));

const reportSchema = z.object({
  id: z.number(),
  project_id: z.number(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  body_html: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  url: z.string(),
});

export const reportsListOperation = {
  method: 'GET',
  path: '/api/mcp/reports/list',
  request: reportsRequestSchema,
  restRequest: z.object({ project_id: projectIdParam } satisfies RestFields),
  response: z.object({ success: z.literal(true), reports: z.array(reportSchema.omit({ body_html: true })) }),
} as const;

export const reportsGetOperation = {
  method: 'GET',
  path: '/api/mcp/reports/get',
  request: reportsRequestSchema,
  restRequest: z.object({
    project_id: projectIdParam,
    slug: z.string(emptySlugMessage).refine((value) => value.trim().length > 0, emptySlugMessage),
  } satisfies RestFields),
  response: z.object({ success: z.literal(true), report: reportSchema }),
} as const;

export const reportsVelocityOperation = {
  method: 'GET',
  path: '/api/mcp/reports/velocity',
  request: reportsRequestSchema,
  restRequest: z.object({ project_id: projectIdParam, range: z.preprocess(blankAsMissing, velocityRangeSchema) } satisfies RestFields),
  response: z.object({ success: z.literal(true), report: responseObject() }),
} as const;

export const reportsStatusUpdateOperation = {
  method: 'POST',
  path: '/api/mcp/reports/status-update',
  request: reportsRequestSchema,
  restRequest: z.object({
    project_id: z.union([z.number(), z.string()], projectIdMessage).transform(String).pipe(projectIdParam),
    range: z.string().nullable().catch(null),
  } satisfies RestFields),
  response: z.object({ success: z.literal(true), url: z.string(), headline: z.string(), title: z.string() }),
} as const;

export const reportsDeleteOperation = {
  method: 'POST',
  path: '/api/mcp/reports/delete',
  request: reportsRequestSchema,
  restRequest: z.object({
    project_id: z.int(projectIdMessage).positive(projectIdMessage).max(DATABASE_INT_MAX, projectIdMessage),
    slug: z.string('slug must be a string'),
  } satisfies RestFields),
  response: z.object({
    success: z.literal(true),
    report: reportSchema.pick({ id: true, project_id: true, slug: true, title: true, url: true }),
  }),
} as const;
