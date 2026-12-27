import { z } from 'zod';
import { parseSort } from '@/lib/mcp/listQuery';
import type { ProjectListItem } from '@/lib/mcp/operations/projects/operation';
import { statusFilterSchema } from '@/lib/mcp-server/validations/common/filters';
import { listFilterSchema, withListQuerySchema } from '@/lib/mcp-server/validations/common/listQuery';
import { paginationSchema, sortOrderSchema } from '@/lib/mcp-server/validations/common/pagination';
import { responseObject } from './list-fields';
import { strictLimitParam } from './list-params';

const projectSortFieldSchema = z.enum(['createdAt', 'title']);

export const projectsListRequestSchema = withListQuerySchema(
  z.object({ status: statusFilterSchema, search: z.string().min(1).optional() }).merge(paginationSchema),
)
  .extend({
    sort_by: projectSortFieldSchema.optional(),
    sort_order: sortOrderSchema,
    sort: z.string().min(1)
      .refine((value) => projectSortFieldSchema.safeParse(parseSort(value).sortBy).success, 'sort must be title or createdAt')
      .optional()
      .describe('Sort by title or createdAt, optionally with :asc or :desc. Boards do not track update times.'),
    filter: listFilterSchema.unwrap().omit({ updated_since: true }).optional(),
  })
  .strict();

export const projectsListRestRequestSchema = z.object({
  limit: strictLimitParam(50, 100),
  offset: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
} satisfies Partial<Record<keyof typeof projectsListRequestSchema.shape, z.ZodType>>);

const projectsListResponseSchema = z.object({
  success: z.boolean(),
  projects: z.array(responseObject<ProjectListItem>()),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
  nextCursor: z.string().nullish(),
});

export type ListProjectsResponse = z.infer<typeof projectsListResponseSchema>;

export const projectsListOperation = {
  method: 'GET',
  path: '/api/mcp/projects',
  request: projectsListRequestSchema,
  restRequest: projectsListRestRequestSchema,
  response: projectsListResponseSchema,
  sortField: projectSortFieldSchema,
} as const;
