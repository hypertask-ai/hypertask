import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import type { McpFieldErrorCode } from '@/lib/mcp/fieldError';
import type { UpdateTaskBody } from '@/lib/mcp/tasks/fields/types';
import { estimateIndexOptionalSchema, labelsAssignSchema, priorityIndexSchema, statusFilterSchema } from '@/lib/mcp-server/validations/common/filters';
import { createTaskIdentificationBaseSchema, restIdentifier, taskIdOneOrManySchema, ticketNumberOneOrManySchema } from '@/lib/mcp-server/validations/common/task-identification';
import { priorityIndexFromName, taskContentTypeSchema } from './tasks-create';

export const tasksUpdateRequestSchema = createTaskIdentificationBaseSchema().extend({
  title: z.string().min(1).optional(),
  description: z.string().trim().min(1).optional()
    .describe('Task description. HTML or structural markdown; content_type can explicitly select either format.'),
  content_type: taskContentTypeSchema,
  inline_images: z.boolean().optional(),
  priority: priorityIndexSchema,
  estimate: estimateIndexOptionalSchema,
  status: statusFilterSchema,
  sectionId: z.number().int().positive().max(DATABASE_INT_MAX).optional(),
  labels: labelsAssignSchema,
  due_date: z.union([z.string(), z.null()]).optional()
    .describe('Due date in ISO 8601 format (e.g. "2026-03-10"). Pass null to clear/remove the due date.'),
  assignee: z.array(z.number().int().positive().max(DATABASE_INT_MAX)).optional(),
  remove_agents: z.array(z.string().trim().min(1).max(120)).min(1).max(20).optional()
    .describe('Agent ids or display names to unassign; people stay assigned.'),
  parent_task_id: z.number().optional().describe('The parent task ID to update the task as a sub-task of.'),
}).strict();

const restIdSchema = restIdentifier(z.coerce.number().int().positive().max(DATABASE_INT_MAX));

export const tasksUpdateRestRequestSchema = z.looseObject({
  ...tasksUpdateRequestSchema.shape,
  id: z.unknown().optional(),
  task_id: restIdentifier(taskIdOneOrManySchema),
  ticket_number: restIdentifier(ticketNumberOneOrManySchema),
  unique_index: restIdSchema,
  project_id: restIdSchema,
  description: z.string().optional(),
  priority: z.preprocess((value) => (typeof value === 'string' ? priorityIndexFromName(value) ?? value : value), priorityIndexSchema).optional(),
  sectionId: restIdentifier(z.number().int().positive().max(DATABASE_INT_MAX)),
  labels: z.preprocess((value) => (Array.isArray(value) ? value : undefined), labelsAssignSchema).optional(),
  assignee: z.array(z.unknown()).optional(),
  parent_task_id: z.number().nullish(),
  dry_run: z.boolean().optional(),
});

const updateBodyFields = {
  task_id: true,
  ticket_number: true,
  unique_index: true,
  project_id: true,
  title: true,
  description: true,
  content_type: true,
  inline_images: true,
  priority: true,
  estimate: true,
  status: true,
  sectionId: true,
  expected_section_id: true,
  expected_updated_at: true,
  labels: true,
  add_labels: true,
  remove_labels: true,
  skip_if_labels_present: true,
  due_date: true,
  assignee: true,
  remove_agents: true,
  parent_task_id: true,
  risk_level: true,
  acceptance_criteria: true,
  verify_command: true,
  pull_request_url: true,
  dry_run: true,
} satisfies Record<keyof UpdateTaskBody, true>;

export const tasksUpdateFieldAliases: Readonly<Record<string, string>> = { id: 'task_id', section_id: 'sectionId' };

export const tasksUpdateAcceptedFields: readonly string[] = [
  ...Object.keys(updateBodyFields),
  ...Object.keys(tasksUpdateFieldAliases),
];

export const tasksUpdateOperation = {
  method: 'POST',
  path: '/api/mcp/tasks/update',
  request: tasksUpdateRequestSchema,
  restRequest: tasksUpdateRestRequestSchema,
  response: z.union([
    z.looseObject({ success: z.boolean(), tasks: z.array(z.looseObject({ id: z.number() })), message: z.string().optional() }),
    z.looseObject({ success: z.literal(true), dry_run: z.literal(true), valid: z.literal(true), would: z.object({ task_ids: z.array(z.number()), request: z.looseObject({}) }) }),
  ]),
  errorCodes: ['invalid_field', 'missing_field', 'not_found', 'forbidden'] satisfies readonly McpFieldErrorCode[],
} as const;
