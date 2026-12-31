import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import type { InboxStructuredDataCompact } from '@/utils/helperFunctions/helperFunctions';
import { parseInt32Id } from '@/lib/mcp/parseInt32Id';
import { responseObject } from './list-fields';
import { strictIdParam } from './list-params';

const MAX_NOTIFICATION_IDS = 100;
const MAX_REMINDER_DELAY_MS = 366 * 24 * 60 * 60 * 1000;

export const INBOX_ITEM_STATES = ['all', 'unread', 'read', 'waiting'] as const;
export const BLOCKER_STATES = ['waiting', 'answered', 'no-question'] as const;

const inboxListRequestFieldsSchema = z
  .object({
    user_id: z.number().int().positive().max(DATABASE_INT_MAX).optional(),
    composition: z.boolean().optional(),
    project_id: z.number().int().positive().max(DATABASE_INT_MAX).optional().describe('Only items on this board. Required when composition is true.'),
    task_id: z.number().int().positive().max(DATABASE_INT_MAX).optional(),
    state: z.enum(['all', 'unread', 'read', 'waiting', 'answered', 'no-question']).optional().describe('answered and no-question need waiting_on.'),
    waiting_on: z.union([z.literal('me'), z.number().int().positive().max(DATABASE_INT_MAX)]).optional().describe('me or a user id: tickets waiting on that user.'),
  })
  .strict();

const databaseIdSchema = z.int().positive().max(DATABASE_INT_MAX);
const blockerSchema = z.object({
  id: databaseIdSchema.describe('Task ID'),
  ticketNumber: z.string().nullable().describe('Ticket number, such as HTPR-1234'),
  url: z.url().describe('Link to the ticket in the app'),
  title: z.string().describe('Ticket title'),
  projectId: databaseIdSchema.describe('Board ID'),
  boardTitle: z.string().describe('Board title'),
  section: z.string().describe('Title of the column the ticket is in'),
  priority: z.string().nullable().describe('Priority name, or null when none is set'),
  waitingSince: z.iso.datetime().nullable().describe('When the ticket was marked as waiting'),
  blockerCommentId: databaseIdSchema.nullable().describe('ID of the comment that holds the question'),
  question: z.string().nullable().describe('Question to answer, read from that comment'),
  recommendation: z.string().nullable().describe('Recommended answer, read from that comment'),
  state: z.enum(BLOCKER_STATES).describe('Whether the question still needs an answer'),
});

const notificationsSchema = z.array(responseObject());
const structuredDataSchema = responseObject<InboxStructuredDataCompact>();

export const inboxListOperation = {
  method: 'GET',
  path: '/api/mcp/inbox/list',
  requestFields: inboxListRequestFieldsSchema,
  request: inboxListRequestFieldsSchema.refine((data) => data.composition !== true || data.project_id !== undefined, {
    message: 'project_id is required when composition is true',
    path: ['project_id'],
  }).refine((data) => data.waiting_on === undefined || (data.composition !== true && data.user_id === undefined), {
    message: 'waiting_on cannot be combined with composition or user_id',
    path: ['waiting_on'],
  }).refine((data) => data.composition !== true || (data.task_id === undefined && data.state === undefined), {
    message: 'composition cannot be combined with task_id or state',
    path: ['composition'],
  }),
  response: z.union([
    z.object({
      success: z.literal(true),
      user_structured_data: structuredDataSchema,
      user_notifications: notificationsSchema,
      agent_structured_data: structuredDataSchema,
      agent_notifications: notificationsSchema,
      user_splits_no_important: z.array(z.unknown()),
      user_show_important_split: z.boolean(),
    }),
    z.object({
      success: z.literal(true),
      structuredData: structuredDataSchema,
      user_notifications: notificationsSchema,
      splitsNoImportant: z.array(z.unknown()),
      showImportantSplit: z.boolean(),
    }),
    z.object({
      success: z.literal(true),
      blockers: z.array(blockerSchema).describe('Tickets waiting on the person or agent named by waiting_on'),
      total: z.int().nonnegative().max(DATABASE_INT_MAX).describe('Number of blockers returned'),
    }).describe('Returned when waiting_on is set'),
  ]),
} as const;

const positiveIntegerParam = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive().max(DATABASE_INT_MAX));
export const inboxListIdsSchema = z.object({
  user_id: strictIdParam('user_id').optional(),
  project_id: strictIdParam('project_id').optional(),
  task_id: strictIdParam('task_id').optional(),
  project: strictIdParam('project').optional(),
  projectId: strictIdParam('projectId').optional(),
  state: z.enum(INBOX_ITEM_STATES, `state must be one of ${INBOX_ITEM_STATES.join(', ')}; answered and no-question need waiting_on`).optional(),
});
const nullableId = z.number().nullable();

export const inboxAgentInvocationsOperation = {
  method: 'GET',
  path: '/api/mcp/inbox/list',
  restRequest: z.object({
    agent_invocations: z.literal('true'),
    project_id: positiveIntegerParam,
    task_id: positiveIntegerParam,
  }),
  response: z.object({
    success: z.literal(true),
    agent_invocations: z.array(z.object({
      id: z.number(), task_id: nullableId, project_id: nullableId, comment_id: nullableId, from_user_id: nullableId,
      created_at: z.iso.datetime(),
    })),
  }),
} as const;

const EMPTY_IDS_ERROR = 'notification_ids must be a non-empty array.';

export const inboxSeenOperation = {
  method: 'POST',
  path: '/api/mcp/inbox/seen',
  restRequest: z.object(
    {
      notification_ids: z
        .array(z.unknown(), EMPTY_IDS_ERROR)
        .min(1, EMPTY_IDS_ERROR)
        .max(MAX_NOTIFICATION_IDS, `notification_ids cannot exceed ${MAX_NOTIFICATION_IDS} entries.`)
        .transform((rawIds) => [
          ...new Set(
            rawIds
              .map((value) => (typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN))
              .filter((id) => parseInt32Id(id) !== null),
          ),
        ])
        .refine((ids) => ids.length > 0, `Provide between 1 and ${MAX_NOTIFICATION_IDS} valid notification ids.`),
    },
    'JSON body must be an object.',
  ),
  response: z.object({ success: z.literal(true), seen_count: z.number() }),
} as const;

const notificationIdsRequestSchema = z.object({ notification_ids: z.array(z.number().int().positive().max(DATABASE_INT_MAX)).min(1) }).strict();

function notificationId(value: unknown): number | null {
  if (typeof value === 'string' && !/^[1-9]\d*$/.test(value)) return null;
  return parseInt32Id(value);
}

function withinReminderWindow(remindAt: Date) {
  const delay = remindAt.getTime() - Date.now();
  return delay > 0 && delay <= MAX_REMINDER_DELAY_MS;
}

const ARCHIVE_IDS_ERROR = `notification_ids must contain 1-${MAX_NOTIFICATION_IDS} entries.`;

const inboxArchiveRestRequestSchema = z.object({
  notification_ids: z
    .array(z.unknown(), ARCHIVE_IDS_ERROR)
    .min(1, ARCHIVE_IDS_ERROR)
    .max(MAX_NOTIFICATION_IDS, ARCHIVE_IDS_ERROR)
    .transform((rawIds) => rawIds.map(notificationId))
    .refine((ids) => !ids.includes(null), 'Invalid notification id.')
    .transform((ids) => [...new Set(ids.filter((id): id is number => id !== null))]),
  remind_at: z
    .unknown()
    .transform((value) => new Date(String(value)))
    .refine(withinReminderWindow, 'remind_at must be a future ISO timestamp within one year.')
    .optional(),
} satisfies Record<keyof typeof notificationIdsRequestSchema.shape | 'remind_at', z.ZodType>);

const inboxArchiveResponseSchema = z.object({ success: z.literal(true), archived_count: z.number() });

export type InboxArchiveResponse = z.infer<typeof inboxArchiveResponseSchema>;

export const inboxArchiveOperation = {
  method: 'POST',
  path: '/api/mcp/inbox/archive',
  request: notificationIdsRequestSchema,
  restRequest: inboxArchiveRestRequestSchema,
  response: inboxArchiveResponseSchema,
} as const;

export const inboxRemindOperation = {
  method: 'POST',
  path: '/api/mcp/inbox/archive',
  restRequest: inboxArchiveRestRequestSchema,
  response: inboxArchiveResponseSchema.extend({
    reminder_count: z.number(),
    delivery_pending: z.boolean(),
    delivery_mode: z.enum(['database_sweep', 'scheduled_job']),
  }),
} as const;

const inboxUnarchiveResponseSchema = z.object({ success: z.literal(true), unarchived_count: z.number() });

export type InboxUnarchiveResponse = z.infer<typeof inboxUnarchiveResponseSchema>;

export const inboxUnarchiveOperation = {
  method: 'POST',
  path: '/api/mcp/inbox/unarchive',
  request: notificationIdsRequestSchema,
  restRequest: z.object({
    notification_ids: z
      .array(z.unknown(), EMPTY_IDS_ERROR)
      .min(1, EMPTY_IDS_ERROR)
      .transform((rawIds) =>
        rawIds.map((id) => parseInt32Id(id)).filter((id) => id !== null),
      )
      .refine((ids) => ids.length > 0, 'No valid notification ids provided.'),
  } satisfies Record<keyof typeof notificationIdsRequestSchema.shape, z.ZodType>),
  response: inboxUnarchiveResponseSchema,
} as const;
