
import { z } from 'zod';
import { getConfig } from '../config/index';
import {
  createTaskIdentificationArraySchema,
  createTaskIdentificationBaseSchema,
  createTaskIdentificationSchema,
  taskIdOneOrManySchema,
  ticketNumberOneOrManySchema,
} from './common/task-identification';
import {
  paginationSchema,
  sortBySchema,
  sortOrderSchema,
  createSearchPaginationSchema,
} from './common/pagination';
import { TASK_SEARCH_SORT_FIELDS } from '@/lib/mcp/listQuery';
import { listQueryToolSchema, withListQuerySchema } from './common/listQuery';
import {
  priorityFilterNoNoneSchema,
  priorityFilterSchema,
  priorityIndexSchema,
  estimateIndexOptionalSchema,
  statusFilterSchema,
  assignedToFilterSchema,
  assignedToSearchFilterSchema,
  labelsFilterSchema,
  labelsAssignSchema,
} from './common/filters';
import { inlineAttachmentsSchema } from './attachment.validation';

const config = getConfig();

const taskContentTypeSchema = z
  .enum(['html', 'markdown'])
  .optional()
  .describe('Input format for description. Defaults to HTML.');

export const SetTaskWaitingOnInputSchema = z.object({
  taskId: z.number().int().positive().max(2_147_483_647).describe('Task database ID from get_tasks.'),
  userId: z.number().int().positive().max(2_147_483_647).nullable().optional().describe('Board member user ID to wait on, or null to clear.'),
  agentId: z.string().uuid().nullable().optional().describe('Board member agent ID to wait on, or null to clear the agent. Do not send with a userId.'),
  blockerCommentId: z.number().int().positive().max(2_147_483_647).nullable().optional().describe('Comment on this task explaining the blocker; null clears the marker. Send with userId to change both atomically.'),
  reason: z.string().trim().min(1).max(500).optional().describe('Why the blocker is cleared. Required when an agent sets blockerCommentId to null on a task that has one; it is written in the note that says who cleared it.'),
}).strict().refine((input) => input.userId !== undefined || input.blockerCommentId !== undefined || input.agentId !== undefined, { message: 'Provide userId, agentId, or blockerCommentId' });

export const FollowTaskInputSchema = z.object({
  action: z.enum(['follow', 'unfollow', 'star', 'unstar', 'remind', 'read']).describe('follow starts following the task, unfollow stops, star and unstar bookmark it privately, remind sets one reminder, read returns the current state.'),
  taskId: z.number().int().positive().max(2_147_483_647).describe('Task database ID from get_tasks.'),
  remindAt: z.string().optional().describe('ISO 8601 date time for the reminder; required by remind and ignored by other actions.'),
}).strict().refine((input) => input.action !== 'remind' || Boolean(input.remindAt), {
  message: 'remind requires remindAt',
  path: ['remindAt'],
});
export const ArchiveTaskInputSchema = createTaskIdentificationSchema();
export const DeleteTaskInputSchema = createTaskIdentificationSchema();

export const ShareTaskInputSchema = z.object({
  taskId: z.number().int().positive().max(2_147_483_647).describe('Task database ID from get_tasks.'),
}).strict();

export const GetTaskShareInputSchema = z.object({
  taskId: z.number().int().positive().max(2_147_483_647).describe('Task database ID from get_tasks.'),
}).strict();

const taskGetFieldsSchema = listQueryToolSchema.shape.fields;

export function getGetTasksInputSchema() {
  return createTaskIdentificationArraySchema().extend({
    fields: taskGetFieldsSchema,
  });
}

export const GetTaskInputSchema = getGetTasksInputSchema();
export type GetTaskInput = z.infer<typeof GetTaskInputSchema>;

export function getTaskContextInputSchema() {
  return z
    .object({
      task_id: z.number().int().positive(),
      project_id: z.number().int().positive(),
      summary: z.boolean().optional(),
    })
    .strict();
}

export const TaskContextInputSchema = getTaskContextInputSchema();
export type TaskContextInput = z.infer<typeof TaskContextInputSchema>;

export function getTaskDescriptionHistoryBaseSchema() {
  return z
    .object({
      action: z.enum(['versions', 'restore']),
      task_id: z.number().int().positive().optional(),
      ticket_number: z.string().trim().min(1).optional(),
      unique_index: z.number().int().positive().optional(),
      project_id: z.number().int().positive().optional(),
      version_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Required when action is restore.'),
    })
    .strict();
}

export function getTaskDescriptionHistoryInputSchema() {
  return getTaskDescriptionHistoryBaseSchema().superRefine((data, ctx) => {
    if (data.action === 'restore' && data.version_id === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'version_id is required for restore',
        path: ['version_id'],
      });
    }
    const named =
      data.task_id !== undefined ||
      data.ticket_number !== undefined ||
      (data.unique_index !== undefined && data.project_id !== undefined);
    if (!named) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide task_id, ticket_number, or project_id + unique_index',
        path: ['task_id'],
      });
    }
  });
}

export const TaskDescriptionHistoryInputSchema =
  getTaskDescriptionHistoryInputSchema();
export type TaskDescriptionHistoryInput = z.infer<
  typeof TaskDescriptionHistoryInputSchema
>;

export function getNextTasksInputSchema() {
  return z
    .object({
      project_id: z.number().int().positive(),
      limit: z.number().int().positive().optional(),
      section: z.string().trim().min(1).optional(),
      exclude_blocked: z.boolean().optional(),
      labels: z.string().trim().min(1).optional(),
      cursor: z.string().trim().min(1).optional(),
    })
    .strict();
}

export const NextTasksInputSchema = getNextTasksInputSchema();
export type NextTasksInput = z.infer<typeof NextTasksInputSchema>;

export function getLinkTasksBaseSchema() {
  return z
    .object({
      action: z.enum(['link', 'list', 'unlink']).default('link'),
      source_task_id: z.coerce.number().int().positive().optional(),
      source_ticket_number: z.string().trim().min(1).optional(),
      source_unique_index: z.coerce.number().int().positive().optional(),
      source_project_id: z.coerce.number().int().positive().optional(),
      target_task_id: z.coerce.number().int().positive().optional(),
      target_ticket_number: z.string().trim().min(1).optional(),
      target_unique_index: z.coerce.number().int().positive().optional(),
      target_project_id: z.coerce.number().int().positive().optional(),
      task_id: z.coerce.number().int().positive().optional(),
      ticket_number: z.string().trim().min(1).optional(),
      unique_index: z.coerce.number().int().positive().optional(),
      project_id: z.coerce.number().int().positive().optional(),
      relation_type: z
        .enum(['RelatedTo', 'BlockedBy', 'BlockedTo'])
        .optional()
        .describe('Required when action is link.'),
    })
    .strict();
}

export function getLinkTasksInputSchema() {
  return getLinkTasksBaseSchema()
    .refine(
      (data) => {
        if (data.action === 'list') {
          const methodCount = [
            data.task_id,
            data.ticket_number,
            data.unique_index,
          ].filter((value) => value !== undefined).length;
          return methodCount === 1;
        }
        const methodCount = [
          data.source_task_id,
          data.source_ticket_number,
          data.source_unique_index,
        ].filter((value) => value !== undefined).length;
        return methodCount === 1;
      },
      {
        message:
          'Provide exactly one task identifier for the selected action',
        path: [
          'task_id',
          'ticket_number',
          'unique_index',
          'source_task_id',
          'source_ticket_number',
          'source_unique_index',
        ],
      }
    )
    .refine(
      (data) => {
        if (data.action === 'list') return true;
        const methodCount = [
          data.target_task_id,
          data.target_ticket_number,
          data.target_unique_index,
        ].filter((value) => value !== undefined).length;
        return methodCount === 1;
      },
      {
        message:
          'Provide exactly one target task identifier',
        path: [
          'target_task_id',
          'target_ticket_number',
          'target_unique_index',
        ],
      }
    )
    .refine(
      (data) =>
        data.action !== 'list' ||
        data.unique_index === undefined ||
        data.project_id !== undefined,
      {
        message: 'project_id is required when using unique_index',
        path: ['project_id'],
      }
    )
    .refine(
      (data) =>
        data.action === 'list' ||
        data.source_unique_index === undefined ||
        data.source_project_id !== undefined ||
        data.project_id !== undefined,
      {
        message:
          'source_project_id or project_id is required when using source_unique_index',
        path: ['source_project_id'],
      }
    )
    .refine(
      (data) =>
        data.action === 'list' ||
        data.target_unique_index === undefined ||
        data.target_project_id !== undefined ||
        data.project_id !== undefined,
      {
        message:
          'target_project_id or project_id is required when using target_unique_index',
        path: ['target_project_id'],
      }
    )
    .refine(
      (data) => data.action !== 'link' || data.relation_type !== undefined,
      {
        message: 'relation_type is required for link',
        path: ['relation_type'],
      }
    );
}

export const LinkTasksInputSchema = getLinkTasksInputSchema();
export type LinkTasksInput = z.infer<typeof LinkTasksInputSchema>;

export function getGetTasksBaseSchema() {
  return createTaskIdentificationBaseSchema().extend({
    task_id: taskIdOneOrManySchema.optional(),
    ticket_number: ticketNumberOneOrManySchema.optional(),
    fields: taskGetFieldsSchema,
  });
}

const listTasksBaseSchema = z
  .object({
    project_id: z.number().int().positive().optional(),
    section_id: z.coerce.number().int().positive().optional(),
    section: z.string().min(1).optional(),
    assigned_to: assignedToFilterSchema,
    priority: priorityFilterNoNoneSchema,
    has_due_date: z.boolean().optional(),
    due_date_before: z.string().datetime().optional(),
    due_date_after: z.string().datetime().optional(),
    status: statusFilterSchema,
    labels: labelsFilterSchema,
    created_by: z.number().int().positive().optional(),
    updated_since: z.string().datetime().optional(),
    created_since: z.string().datetime().optional(),
    has_comments: z.boolean().optional(),
    has_attachments: z.boolean().optional(),
    search: z.string().min(1).optional(),
  })
  .merge(paginationSchema)

function finishListTasksSchema<T extends z.ZodObject<z.ZodRawShape>>(schema: T) {
  return schema
    .extend({
      sort_by: sortBySchema,
      sort_order: sortOrderSchema,
    })
    .strict()
}

export function getListTasksInputSchema() {
  return finishListTasksSchema(withListQuerySchema(listTasksBaseSchema))
}

export const ListTasksInputSchema = finishListTasksSchema(
  withListQuerySchema(listTasksBaseSchema),
)
export type ListTasksInput = z.infer<typeof ListTasksInputSchema>;

const searchTasksBaseSchema = z
  .object({
    query: z
      .string()
      .max(config.limits.searchQueryMaxLength, `Search query cannot exceed ${config.limits.searchQueryMaxLength} characters`),
    board_id: z.number().int().positive().optional(),
    project_id: z.number().int().positive().optional(),
  })
  .merge(createSearchPaginationSchema(config.limits.searchLimitMax, config.limits.searchLimitDefault))

const searchSortField = z
  .string()
  .min(1)
  .optional()
  .describe(
    `Sort as one of ${TASK_SEARCH_SORT_FIELDS.join(', ')}, or field:asc or field:desc. Example: updatedAt:desc.`,
  )

function finishSearchTasksSchema<T extends z.ZodObject<z.ZodRawShape>>(schema: T) {
  return withListQuerySchema(schema, { omitQuery: true }).extend({ sort: searchSortField }).strict()
}

export function getSearchTasksInputSchema() {
  return finishSearchTasksSchema(searchTasksBaseSchema)
}

export const SearchTasksInputSchema = finishSearchTasksSchema(searchTasksBaseSchema)
export type SearchTasksInput = z.infer<typeof SearchTasksInputSchema>;

const enhancedSearchTasksBaseSchema = z
  .object({
    query: z
      .string()
      .max(config.limits.searchQueryMaxLength, `Search query cannot exceed ${config.limits.searchQueryMaxLength} characters`),
    board_id: z.number().int().positive().optional(),
    project_id: z.number().int().positive().optional(),
    assigned_to: assignedToSearchFilterSchema,
    priority: priorityFilterSchema,
    section: z.string().min(1).optional(),
    has_due_date: z.boolean().optional(),
    status: statusFilterSchema,
  })
  .merge(createSearchPaginationSchema(config.limits.searchLimitMax, config.limits.searchLimitDefault))

export function getEnhancedSearchTasksInputSchema() {
  return finishSearchTasksSchema(enhancedSearchTasksBaseSchema)
}

export const EnhancedSearchTasksInputSchema = finishSearchTasksSchema(enhancedSearchTasksBaseSchema)
export type EnhancedSearchTasksInput = z.infer<typeof EnhancedSearchTasksInputSchema>;

export function getFindRelatedTasksInputSchema() {
  return createTaskIdentificationBaseSchema()
    .extend({
      text: z
        .string()
        .trim()
        .min(1, 'text must not be empty')
        .max(2000, 'text cannot exceed 2000 characters')
        .optional(),
      limit: z.number().int().positive().optional(),
    })
    .strict()
    .refine(
      (data) => {
        const methodCount = [
          data.task_id ?? data.id,
          data.ticket_number,
          data.unique_index,
        ].filter((value) => value !== undefined).length;
        return methodCount + Number(data.text !== undefined) === 1;
      },
      {
        message:
          'Provide exactly one of task_id, ticket_number, (project_id + unique_index), or text',
        path: ['task_id', 'ticket_number', 'unique_index', 'text'],
      }
    )
    .refine(
      (data) =>
        data.unique_index === undefined || data.project_id !== undefined,
      {
        message: 'project_id is required when using unique_index',
        path: ['project_id'],
      }
    )
    .refine(
      (data) => data.text === undefined || data.project_id === undefined,
      {
        message: 'project_id can only qualify a task identifier',
        path: ['project_id'],
      }
    );
}

export const FindRelatedTasksInputSchema = getFindRelatedTasksInputSchema();
export type FindRelatedTasksInput = z.infer<typeof FindRelatedTasksInputSchema>;


export function getUpdateTaskBaseSchema() {
  return createTaskIdentificationBaseSchema()
    .extend({
      title: z.string().min(1).optional(),
      description: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe('Task description. HTML or structural markdown; content_type can explicitly select either format.'),
      content_type: taskContentTypeSchema,
      inline_images: z.boolean().optional(),
      priority: priorityIndexSchema,
      estimate: estimateIndexOptionalSchema,
      status: statusFilterSchema,
      sectionId: z.number().int().positive().optional(),
      labels: labelsAssignSchema,
      due_date: z
        .union([z.string(), z.null()])
        .optional()
        .describe('Due date in ISO 8601 format (e.g. "2026-03-10"). Pass null to clear/remove the due date.'),
      assignee: z.array(z.number().int().positive()).optional(),
      remove_agents: z
        .array(z.string().trim().min(1).max(120))
        .min(1)
        .max(20)
        .optional()
        .describe(
          'Agent ids or display names to remove from this ticket. Removes only those agent assignees; people stay assigned. Use hypertask_list_project_members to resolve a name to an agent id.'
        ),
      parent_task_id: z
      .number()
      .optional()
      .describe('The parent task ID to update the task as a sub-task of.'),
      attachments: inlineAttachmentsSchema,
    })
    .strict();
}

export function getUpdateTaskInputSchema() {
  const baseSchema = getUpdateTaskBaseSchema();

  return baseSchema
    .refine(
      (data) => {
        const hasTaskId = data.id !== undefined || data.task_id !== undefined;
        const hasTicketNumber = data.ticket_number !== undefined;
        const hasUniqueIndex = data.unique_index !== undefined && data.project_id !== undefined;
        return hasTaskId || hasTicketNumber || hasUniqueIndex;
      },
      {
        message: 'Either task_id, ticket_number, or (project_id + unique_index) must be provided',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    )
    .refine(
      (data) => {
        const hasTaskId = data.id !== undefined || data.task_id !== undefined;
        const hasTicketNumber = data.ticket_number !== undefined;
        const hasUniqueIndex = data.unique_index !== undefined;
        const methodCount = [hasTaskId, hasTicketNumber, hasUniqueIndex].filter(Boolean).length;
        return methodCount <= 1;
      },
      {
        message: 'Cannot provide multiple identification methods. Use either task_id, ticket_number, or (project_id + unique_index), but not multiple.',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    )
    .refine(
      (data) => {
        if (data.unique_index !== undefined) {
          return data.project_id !== undefined;
        }
        return true;
      },
      {
        message: 'project_id is required when using unique_index',
        path: ['project_id'],
      }
    )
    .refine(
      (data) => {
        const hasUpdateFields =
          data.title !== undefined ||
          data.description !== undefined ||
          data.priority !== undefined ||
          data.estimate !== undefined ||
          data.status !== undefined ||
          data.sectionId !== undefined ||
          data.labels !== undefined ||
          data.due_date !== undefined ||
          data.assignee !== undefined ||
          data.remove_agents !== undefined ||
          data.parent_task_id !== undefined ||
          data.attachments !== undefined;
        return hasUpdateFields;
      },
      {
        message: 'At least one update field (title, description, priority, estimate, status, sectionId, labels, due_date, assignee, remove_agents, parent_task_id, attachments) must be provided',
        path: ['title', 'description', 'priority', 'estimate', 'status', 'sectionId', 'labels', 'due_date', 'assignee', 'remove_agents', 'parent_task_id', 'attachments'],
      }
    );
}

export const UpdateTaskInputSchema = getUpdateTaskInputSchema();
export type UpdateTaskInput = z.infer<typeof UpdateTaskInputSchema>;

export function getAssignUserBaseSchema() {
  return createTaskIdentificationBaseSchema().extend({
    intent: z
      .enum(['assign', 'unassign'])
      .default('assign')
      .describe(
        'assign: idempotent add — assigns if not already assigned; if already assigned, no-op. unassign: remove this user from assignees.',
      ),
    user_id: z
      .coerce.number()
      .int()
      .positive()
      .optional()
      .describe('User ID to assign or unassign (use intent: unassign to remove).'),
    user_ids: z
      .array(z.coerce.number().int().positive())
      .min(1, 'user_ids is empty: name at least one user id, or use user_id, agent_id, or assign_self')
      .optional()
      .describe('For multiple mode: user IDs; each user follows intent (assign = idempotent, unassign = remove).'),
    agent_id: z
      .string()
      .uuid()
      .optional()
      .describe('Agent owner only: assign or unassign one of your own agents to the task, no user_id needed. Mirrors the REST agent_id field.'),
    assign_self: z
      .boolean()
      .optional()
      .describe('Agent token only: assign the calling agent to the task, no user_id needed. Mirrors the REST assign_self flag.'),
  }).strict();
}

export function getAssignUserInputSchema() {
  const baseSchema = getAssignUserBaseSchema();

  return baseSchema
    .refine(
      (data) => {
        const hasTaskId = data.id !== undefined || data.task_id !== undefined;
        const hasTicketNumber = data.ticket_number !== undefined;
        const hasUniqueIndex = data.unique_index !== undefined && data.project_id !== undefined;
        return hasTaskId || hasTicketNumber || hasUniqueIndex;
      },
      {
        message: 'Either task_id, ticket_number, or (project_id + unique_index) must be provided',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    )
    .refine(
      (data) => {
        const hasTaskId = data.id !== undefined || data.task_id !== undefined;
        const hasTicketNumber = data.ticket_number !== undefined;
        const hasUniqueIndex = data.unique_index !== undefined;
        const methodCount = [hasTaskId, hasTicketNumber, hasUniqueIndex].filter(Boolean).length;
        return methodCount <= 1;
      },
      {
        message: 'Cannot provide multiple identification methods. Use either task_id, ticket_number, or (project_id + unique_index), but not multiple.',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    )
    .refine(
      (data) => {
        if (data.unique_index !== undefined) {
          return data.project_id !== undefined;
        }
        return true;
      },
      {
        message: 'project_id is required when using unique_index',
        path: ['project_id'],
      }
    )
    .refine(
      (data) => {
        const hasUserId = data.user_id !== undefined;
        const hasUserIds = data.user_ids !== undefined;
        const hasAgentId = data.agent_id !== undefined;
        return hasUserId || hasUserIds || hasAgentId || data.assign_self === true;
      },
      {
        message: 'Name who to assign or unassign: provide exactly one of user_id, user_ids, agent_id, or assign_self (agent tokens only)',
        path: ['user_id', 'user_ids', 'agent_id', 'assign_self'],
      }
    )
    .refine(
      (data) => {
        const hasUserId = data.user_id !== undefined;
        const hasUserIds = data.user_ids !== undefined;
        const hasAgentId = data.agent_id !== undefined;
        return [hasUserId, hasUserIds, hasAgentId].filter(Boolean).length <= 1;
      },
      {
        message: 'Cannot provide multiple assignee identification methods. Use one of user_id, user_ids, or agent_id.',
        path: ['user_id', 'user_ids', 'agent_id'],
      }
    )
    .refine(
      (data) =>
        data.assign_self !== true ||
        (data.user_id === undefined && data.user_ids === undefined),
      {
        message: 'assign_self already names you; drop user_id and user_ids',
        path: ['assign_self', 'user_id', 'user_ids'],
      }
    );
}

export const AssignUserInputSchema = getAssignUserInputSchema();
export type AssignUserInput = z.infer<typeof AssignUserInputSchema>;

export function getCreateTaskInputSchema() {
  return z
    .object({
      project_id: z.coerce
        .number()
        .int()
        .positive()
        .describe('The project ID to create the task in (number; strings like "1511" are auto-converted)'),
      title: z
        .string()
        .min(1)
        .max(500)
        .optional()
        .describe('The title of the task. Optional when compose is true, where Task Writer writes it from prompt or description.'),
      description: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe('Task description. HTML or structural markdown; content_type can explicitly select either format.'),
      content_type: taskContentTypeSchema,
      inline_images: z.boolean().optional(),
      section_id: z.coerce
        .number()
        .int()
        .positive()
        .optional()
        .describe('The section ID to place the task in. Use hypertask_section with action=list to find available sections.'),
      priority: priorityIndexSchema.describe('Priority index: 0=None, 1=Urgent, 2=High, 3=Medium, 4=Low'),
      estimate: estimateIndexOptionalSchema.describe(
        'Estimate index: 0=no size; 2=XS, 3=S, 4=M, 5=L, 6=XL (matches product; 1 and 7 invalid).'
      ),
      labels: labelsAssignSchema,
      due_date: z
        .string()
        .optional()
        .describe('Due date in ISO 8601 format (e.g. "2026-03-10" or "2026-03-10T00:00:00Z").'),
      parent_task_id: z
      .number()
      .optional()
      .describe('The parent task ID to create the task as a sub-task of. If not provided, the task will be created as a top-level task.'),
      assignee: z.array(z.number().int().positive()).optional(),
      attachments: inlineAttachmentsSchema,
      compose: z
        .boolean()
        .optional()
        .describe('When true, Task Writer and board search write the title, description, priority, size and labels from prompt or description in one call. The task is still created with your own words when the writer is unavailable.'),
      prompt: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe('A rough note to write the task from. Send it with compose true and no title.'),
      custom_instructions: z
        .string()
        .optional()
        .describe('Extra instructions for Task Writer when compose is true.'),
    })
    .strict();
}

export const CreateTaskInputSchema = getCreateTaskInputSchema().refine(
  (input) => Boolean(input.title?.trim()) || (input.compose === true && Boolean(input.prompt || input.description)),
  { message: 'title is required unless compose is true with a prompt or description', path: ['title'] }
);
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;

export function getMoveTaskBetweenBoardsBaseSchema() {
  return createTaskIdentificationBaseSchema()
    .extend({
      target_project_id: z
        .coerce.number()
        .int()
        .positive()
        .describe('The destination board/project ID. Pass the task\'s current board, with target_section_id, to move it to another column on the same board.'),
      target_section_id: z
        .coerce.number()
        .int()
        .positive()
        .optional()
        .describe(
          'Optional section/column ID on the target board. Use hypertask_section with action=list and the target project to find available section IDs.'
        ),
    })
    .strict();
}

export function getMoveTaskBetweenBoardsInputSchema() {
  return getMoveTaskBetweenBoardsBaseSchema()
    .refine(
      (data) => {
        const hasTaskId = data.id !== undefined || data.task_id !== undefined;
        const hasTicketNumber = data.ticket_number !== undefined;
        const hasUniqueIndex = data.unique_index !== undefined && data.project_id !== undefined;
        return hasTaskId || hasTicketNumber || hasUniqueIndex;
      },
      {
        message: 'Either task_id, ticket_number, or (project_id + unique_index) must be provided',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    )
    .refine(
      (data) => {
        const hasTaskId = data.id !== undefined || data.task_id !== undefined;
        const hasTicketNumber = data.ticket_number !== undefined;
        const hasUniqueIndex = data.unique_index !== undefined;
        const methodCount = [hasTaskId, hasTicketNumber, hasUniqueIndex].filter(Boolean).length;
        return methodCount <= 1;
      },
      {
        message:
          'Cannot provide multiple identification methods. Use either task_id, ticket_number, or (project_id + unique_index), but not multiple.',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    )
    .refine(
      (data) => {
        if (data.unique_index !== undefined) {
          return data.project_id !== undefined;
        }
        return true;
      },
      {
        message: 'project_id is required when using unique_index',
        path: ['project_id'],
      }
    );
}

export const MoveTaskBetweenBoardsInputSchema = getMoveTaskBetweenBoardsInputSchema();
export type MoveTaskBetweenBoardsInput = z.infer<typeof MoveTaskBetweenBoardsInputSchema>;

export function getGetTaskTreeBaseSchema() {
  return z
    .object({
      ticket_number: z.string().trim().min(1).optional().describe('Ticket number of the task (e.g. HTPR-15)'),
      task_id: z.coerce.number().int().positive().optional().describe('Numeric task ID'),
      depth: z.coerce.number().int().min(0).optional().describe('How many levels deep to show. Use 0 for the root only; omit for the full tree.'),
    })
    .strict();
}

export function getGetTaskTreeInputSchema() {
  return getGetTaskTreeBaseSchema().refine(
      (data) => (data.ticket_number !== undefined) !== (data.task_id !== undefined),
      { message: 'Provide either ticket_number or task_id, not both and not neither.' }
    );
}

export const GetTaskTreeInputSchema = getGetTaskTreeInputSchema();
export type GetTaskTreeInput = z.infer<typeof GetTaskTreeInputSchema>;
