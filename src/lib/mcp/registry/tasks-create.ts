import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import type { McpAgentSummary } from '@/lib/mcp/agents';
import type { McpFieldErrorCode } from '@/lib/mcp/fieldError';
import type { TaskDetail } from '@/lib/mcp/tasks/types';
import { PriorityConstants } from '@/lib/mcp-server/utils/constants';
import { estimateIndexOptionalSchema, labelsAssignSchema, priorityIndexSchema } from '@/lib/mcp-server/validations/common/filters';

export const taskContentTypeSchema = z.enum(['html', 'markdown']).optional().describe('Input format for description. Defaults to HTML.');

export const tasksCreateRequestSchema = z.strictObject({
  project_id: z.coerce.number().int().positive().max(DATABASE_INT_MAX).describe('The project ID to create the task in (number; strings like "1511" are auto-converted)'),
  title: z.string().min(1).max(500).optional().describe('The title of the task. Optional when compose is true, where Task Writer writes it from prompt or description.'),
  description: z.string().trim().min(1).optional().describe('Task description. HTML or structural markdown; content_type can explicitly select either format.'),
  content_type: taskContentTypeSchema,
  inline_images: z.boolean().optional(),
  section_id: z.coerce.number().int().positive().max(DATABASE_INT_MAX).optional().describe('The section ID to place the task in. Use hypertask_section with action=list to find available sections.'),
  priority: priorityIndexSchema.describe('Priority index: 0=None, 1=Urgent, 2=High, 3=Medium, 4=Low'),
  estimate: estimateIndexOptionalSchema.describe(
    'Estimate: 0=no size; 2=XS, 3=S, 4=M, 5=L, 6=XL (1 is invalid).'
  ),
  labels: labelsAssignSchema,
  due_date: z.string().optional().describe('Due date in ISO 8601 format (e.g. "2026-03-10" or "2026-03-10T00:00:00Z").'),
  parent_task_id: z.number().optional().describe('The parent task ID to create the task as a sub-task of. If not provided, the task will be created as a top-level task.'),
  assignee: z.array(z.number().int().positive().max(DATABASE_INT_MAX)).optional(),
  compose: z.boolean().optional().describe('When true, Task Writer and board search write the title, description, priority, size and labels from prompt or description in one call. The task is still created with your own words when the writer is unavailable.'),
  prompt: z.string().trim().min(1).optional().describe('A rough note to write the task from. Send it with compose true and no title.'),
  custom_instructions: z.string().optional().describe('Extra instructions for Task Writer when compose is true.'),
});

const normalizePriorityName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

const priorityIndexByName = new Map<string, number>([
  ['none', 0],
  ...PriorityConstants.map((item): [string, number] => [normalizePriorityName(item.Priority_Value), item.priority_index]),
]);

export function priorityIndexFromName(name: string): number | undefined {
  return priorityIndexByName.get(normalizePriorityName(name));
}

const databaseIdSchema = (message: string) => z.int32(message).positive(message);

const restAssigneesSchema = (field: 'assignee' | 'assignee_ids') =>
  z
    .array(databaseIdSchema(`${field} must contain only positive integers`), `${field} must be an array of positive user IDs (e.g. [1, 2, 3])`)
    .nullish();

const tasksCreateRestBodySchema = z
  .looseObject({
    ...tasksCreateRequestSchema.shape,
    project_id: databaseIdSchema('project_id must be a positive integer'),
    section_id: databaseIdSchema('section_id must be a positive integer').optional(),
    parent_task_id: databaseIdSchema('parent_task_id must be a positive integer').optional(),
    title: z.string().max(500).nullish(),
    description: z.string().nullish(),
    prompt: z.string().nullish(),
    custom_instructions: z.string().nullish(),
    due_date: z.string().nullish(),
    priority: z
      .preprocess((value) => (typeof value === 'string' ? priorityIndexFromName(value) ?? value : value), priorityIndexSchema)
      .optional(),
    assignee: restAssigneesSchema('assignee'),
    assignee_ids: restAssigneesSchema('assignee_ids'),
    images: z.array(z.string()).optional(),
    dry_run: z.boolean().optional(),
  });

export const tasksCreateFieldAliases: Readonly<Record<string, string>> = { sectionId: 'section_id' };

export const tasksCreateAcceptedFields: readonly string[] = [
  ...Object.keys(tasksCreateRestBodySchema.shape),
  ...Object.keys(tasksCreateFieldAliases),
];

export const tasksCreateRestRequestSchema = tasksCreateRestBodySchema
  .transform(({ assignee, assignee_ids, ...request }) => ({
    ...request,
    assignee_ids: [...new Set([...(assignee ?? []), ...(assignee_ids ?? [])])],
  }));

const responseObject = <T extends object>() =>
  z.custom<T>((value) => typeof value === 'object' && value !== null);

const createdTaskResponseSchema = z.object({
  success: z.boolean(),
  idempotent_replayed: z.literal(true).optional(),
  task: responseObject<TaskDetail>(),
  agent: responseObject<McpAgentSummary>().optional(),
  message: z.string().optional(),
  composed: z.boolean().optional(),
  compose_fallback_reason: z.string().optional(),
});

const dryRunResponseSchema = z.object({
  success: z.literal(true),
  dry_run: z.literal(true),
  valid: z.literal(true),
  would: z.looseObject({ project_id: z.number(), title: z.string(), assignee_ids: z.array(z.number()) }),
});

export type CreatedTaskResponse = z.infer<typeof createdTaskResponseSchema>;

export const tasksCreateOperation = {
  method: 'POST',
  path: '/api/mcp/tasks/create',
  request: tasksCreateRequestSchema,
  restRequest: tasksCreateRestRequestSchema,
  response: z.union([createdTaskResponseSchema, dryRunResponseSchema]),
  errorCodes: ['invalid_field', 'missing_field', 'not_found', 'forbidden'] satisfies readonly McpFieldErrorCode[],
} as const;
