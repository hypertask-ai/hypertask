import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import type { TaskListItem } from '@/lib/mcp/operations/tasks/operation';
import { assignedToFilterSchema, labelsFilterSchema, priorityFilterNoNoneSchema, statusFilterSchema } from '@/lib/mcp-server/validations/common/filters';
import { listFilterSchema, withListQuerySchema } from '@/lib/mcp-server/validations/common/listQuery';
import { paginationSchema, sortOrderSchema } from '@/lib/mcp-server/validations/common/pagination';
import { responseObject } from './list-fields';
import { blankAsMissing, strictBooleanParam, strictIdParam, strictSortParam } from './list-params';

const taskSortFields = ['createdAt', 'updatedAt', 'dueDate', 'priority', 'title', 'id'] as const;

const listTasksBaseSchema = z.object({
  project_id: z.number().int().positive().max(DATABASE_INT_MAX).optional(),
  section_id: z.coerce.number().int().positive().max(DATABASE_INT_MAX).optional(),
  section: z.string().min(1).optional(),
  assigned_to: assignedToFilterSchema,
  priority: priorityFilterNoNoneSchema,
  has_due_date: z.boolean().optional(),
  due_date_before: z.string().datetime().optional(),
  due_date_after: z.string().datetime().optional(),
  status: statusFilterSchema,
  labels: labelsFilterSchema,
  created_by: z.number().int().positive().max(DATABASE_INT_MAX).optional(),
  updated_since: z.string().datetime().optional(),
  created_since: z.string().datetime().optional(),
  has_comments: z.boolean().optional(),
  has_attachments: z.boolean().optional(),
  search: z.string().min(1).optional(),
}).merge(paginationSchema);

export const tasksListRequestSchema = withListQuerySchema(listTasksBaseSchema)
  .extend({ sort_by: z.enum(taskSortFields).optional(), sort_order: sortOrderSchema })
  .strict();

const textParam = z.string().transform((value) => value || undefined).optional();

export const tasksListRestRequestSchema = z.object({
  has_due_date: strictBooleanParam('has_due_date'),
  due_date_before: textParam,
  due_date_after: textParam,
  created_by: z.preprocess(blankAsMissing, strictIdParam('created_by').optional()),
  updated_since: textParam,
  created_since: textParam,
  has_comments: strictBooleanParam('has_comments'),
  has_attachments: strictBooleanParam('has_attachments'),
  search: textParam,
  sort_by: strictSortParam('sort_by', taskSortFields),
} satisfies Partial<Record<keyof typeof tasksListRequestSchema.shape, z.ZodType>>);

const listedTasksResponseSchema = z.object({
  success: z.boolean(),
  tasks: z.array(responseObject<TaskListItem>()),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
  nextCursor: z.string().nullable(),
  metadata: z.object({ projectCount: z.number().optional(), sectionCount: z.number().optional() }).optional(),
});

const identifiedTasksResponseSchema = z.looseObject({ success: z.literal(true), tasks: z.array(responseObject()) });

export type ListTasksResponse = z.infer<typeof listedTasksResponseSchema>;

const tasksListQueryKeys: readonly string[] = [
  ...Object.keys(tasksListRequestSchema.shape),
  'projectId',
  'project',
  'board_id',
  'boardId',
  'task_id',
  'ticket_number',
  'unique_index',
  ...Object.keys(listFilterSchema.unwrap().shape).map((key) => `filter.${key}`),
];

const tasksListQueryAliases: Readonly<Record<string, string>> = {
  ticket: 'ticket_number',
  ticketNumber: 'ticket_number',
  id: 'task_id',
  q: 'search',
  board: 'board_id',
  assignee: 'assigned_to',
};

export const tasksListOperation = {
  method: 'GET',
  path: '/api/mcp/tasks',
  request: tasksListRequestSchema,
  restRequest: tasksListRestRequestSchema,
  queryKeys: tasksListQueryKeys,
  queryAliases: tasksListQueryAliases,
  response: z.union([listedTasksResponseSchema, identifiedTasksResponseSchema]),
  statuses: statusFilterSchema.unwrap().options,
  sortFields: taskSortFields,
} as const;
