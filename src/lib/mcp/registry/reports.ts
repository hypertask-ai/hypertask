import { z } from 'zod';
import { REPORT_BODY_MAX, REPORT_CAPABILITIES, REPORT_SLUG_RE } from '@/utils/controllers/reports/reportLimits';
import { responseObject } from './list-fields';
import { positiveIdParam } from './rest-fields';

const REPORT_SLUG_MAX_LENGTH = 64;
const REPORT_TITLE_MAX_LENGTH = 200;

export const reportsRequestSchema = z
  .object({
    action: z.enum(['list', 'get', 'velocity', 'status_update', 'create', 'update', 'delete']),
    range: z.string().max(8).optional(),
    project_id: z.coerce.number().int().positive('project_id must be a positive integer').optional(),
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
    description: z.string('description must be a string or null').nullable().optional(),
    body_html: z
      .string()
      .max(REPORT_BODY_MAX, `body_html cannot exceed ${REPORT_BODY_MAX} characters. ${REPORT_CAPABILITIES}`)
      .optional(),
  })
  .strict();

type RequestField = keyof typeof reportsRequestSchema.shape;

const projectIdMessage = 'project_id must be a positive integer';
const emptySlugMessage = 'slug must be a non-empty string';

const queryProjectIdSchema = positiveIdParam(projectIdMessage);
const bodyProjectIdSchema = z.int(projectIdMessage).positive(projectIdMessage);
const bodySlugSchema = z.string('slug must be a string');
const bodyTitleSchema = z.string('title must be a string');
const bodyHtmlSchema = z.string(`body_html must be a string\n\n${REPORT_CAPABILITIES}`);

const reportsListRestRequestSchema = z.object({
  project_id: queryProjectIdSchema,
} satisfies Partial<Record<RequestField, z.ZodType>>);

const reportsGetRestRequestSchema = z.object({
  project_id: queryProjectIdSchema,
  slug: z.string(emptySlugMessage).refine((value) => value.trim().length > 0, emptySlugMessage),
} satisfies Partial<Record<RequestField, z.ZodType>>);

const reportsVelocityRestRequestSchema = z.object({
  project_id: queryProjectIdSchema,
  range: z.string().nullable().default(null),
} satisfies Partial<Record<RequestField, z.ZodType>>);

const reportsStatusUpdateRestRequestSchema = z.object({
  project_id: z.union([z.number(), z.string()], projectIdMessage).transform(String).pipe(queryProjectIdSchema),
  range: z.string().nullable().catch(null),
} satisfies Partial<Record<RequestField, z.ZodType>>);

const reportsCreateRestRequestSchema = z.object({
  project_id: bodyProjectIdSchema,
  slug: bodySlugSchema,
  title: bodyTitleSchema,
  description: reportsRequestSchema.shape.description,
  body_html: bodyHtmlSchema,
} satisfies Partial<Record<RequestField, z.ZodType>>);

const reportsUpdateRestRequestSchema = z.object({
  project_id: bodyProjectIdSchema,
  slug: bodySlugSchema,
  title: bodyTitleSchema.optional(),
  description: reportsRequestSchema.shape.description,
  body_html: bodyHtmlSchema.optional(),
} satisfies Partial<Record<RequestField, z.ZodType>>);

const reportsDeleteRestRequestSchema = z.object({
  project_id: bodyProjectIdSchema,
  slug: bodySlugSchema,
} satisfies Partial<Record<RequestField, z.ZodType>>);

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

const oneReportResponseSchema = z.object({ success: z.literal(true), report: reportSchema });

export const reportsListOperation = {
  method: 'GET',
  path: '/api/mcp/reports/list',
  request: reportsRequestSchema,
  restRequest: reportsListRestRequestSchema,
  response: z.object({ success: z.literal(true), reports: z.array(reportSchema.omit({ body_html: true })) }),
} as const;

export const reportsGetOperation = {
  method: 'GET',
  path: '/api/mcp/reports/get',
  request: reportsRequestSchema,
  restRequest: reportsGetRestRequestSchema,
  response: oneReportResponseSchema,
} as const;

export const reportsVelocityOperation = {
  method: 'GET',
  path: '/api/mcp/reports/velocity',
  request: reportsRequestSchema,
  restRequest: reportsVelocityRestRequestSchema,
  response: z.object({ success: z.literal(true), report: responseObject() }),
} as const;

export const reportsStatusUpdateOperation = {
  method: 'POST',
  path: '/api/mcp/reports/status-update',
  request: reportsRequestSchema,
  restRequest: reportsStatusUpdateRestRequestSchema,
  response: z.object({ success: z.literal(true), url: z.string(), headline: z.string(), title: z.string() }),
} as const;

export const reportsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/reports/create',
  request: reportsRequestSchema,
  restRequest: reportsCreateRestRequestSchema,
  response: oneReportResponseSchema,
} as const;

export const reportsUpdateOperation = {
  method: 'POST',
  path: '/api/mcp/reports/update',
  request: reportsRequestSchema,
  restRequest: reportsUpdateRestRequestSchema,
  response: oneReportResponseSchema,
} as const;

export const reportsDeleteOperation = {
  method: 'POST',
  path: '/api/mcp/reports/delete',
  request: reportsRequestSchema,
  restRequest: reportsDeleteRestRequestSchema,
  response: z.object({
    success: z.literal(true),
    report: reportSchema.pick({ id: true, project_id: true, slug: true, title: true, url: true }),
  }),
} as const;
