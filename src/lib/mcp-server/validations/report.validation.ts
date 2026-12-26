
import { z } from 'zod';

import { reportsRequestSchema } from '@/lib/mcp/registry/reports';
import { REPORT_CAPABILITIES } from '@/utils/controllers/reports/reportLimits';

export function getReportCrudBaseSchema() {
  return reportsRequestSchema;
}

export function getReportCrudInputSchema() {
  return getReportCrudBaseSchema().superRefine((data, ctx) => {
    if (data.project_id === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'project_id is required for all actions',
        path: ['project_id'],
      });
    }

    if (
      data.action !== 'list' &&
      data.action !== 'velocity' &&
      data.action !== 'status_update' &&
      data.slug === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'slug is required for get, create, update, and delete',
        path: ['slug'],
      });
    }

    if (data.action === 'create' && data.title === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'title is required for create',
        path: ['title'],
      });
    }

    if (data.action === 'create' && data.body_html === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `body_html is required for create. ${REPORT_CAPABILITIES}`,
        path: ['body_html'],
      });
    }

    if (
      data.action === 'update' &&
      data.title === undefined &&
      data.description === undefined &&
      data.body_html === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At least one of title, description, or body_html is required for update',
        path: ['title'],
      });
    }
  });
}

export const ReportCrudInputSchema = getReportCrudInputSchema();
export type ReportCrudInput = z.infer<ReturnType<typeof getReportCrudBaseSchema>>;
