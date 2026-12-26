import { z } from 'zod';
import type { McpFieldErrorCode } from '@/lib/mcp/fieldError';
import { getConfig } from '@/lib/mcp-server/config/index';
import { createTaskIdentificationBaseSchema, restIdentifier, ticketNumberSchema } from '@/lib/mcp-server/validations/common/task-identification';

const { commentTextMaxLength } = getConfig().limits;

export const mentionEntrySchema = z.union([
  z.string().trim().min(1, 'mention name cannot be empty').max(120, 'mention name cannot exceed 120 characters'),
  z.object({ user_id: z.coerce.number().int().positive('user_id must be a positive integer'), display_name: z.string().min(1, 'display_name cannot be empty') }),
]);

const replyIdSchema = (field: string) =>
  z.coerce.number().int().safe().positive(`${field} must be a positive integer`).optional();

export const commentsCreateRequestSchema = createTaskIdentificationBaseSchema().extend({
  text: z.string().trim().min(1, 'Comment text cannot be empty')
    .max(commentTextMaxLength, `Comment text cannot exceed ${commentTextMaxLength} characters`)
    .describe('Comment text. HTML or structural markdown; content_type can explicitly select either format. Use @DisplayName with matching mentions entries.'),
  content_type: z.enum(['html', 'markdown']).optional().describe('Input format for text. Defaults to HTML.'),
  inline_images: z.boolean().optional(),
  mentions: z.array(mentionEntrySchema).optional()
    .describe('One entry per person mentioned in the text. Pass a display name or user id ("Mohsin" or "193") and the server resolves it against the board members, turning each @Name in the text into a real mention that notifies the person. An unknown or ambiguous name is refused with close matches and nothing posts. Object form { user_id, display_name } still works. List names with list_project_members.'),
  kind: z.enum(['question', 'qa', 'done']).optional()
    .describe('An agent comment with no kind is saved to the agent log, not the ticket thread, and people do not see it. Add kind question, qa or done to post for people. Attachments require an explicit kind. People comments use short plain sentences, without technical details or status lines. To post for people, pass kind: question for a decision by a person, qa for a QA verdict, or done for the closing summary.'),
  has_attachments: z.boolean().optional()
    .describe('Set true when files will be attached after creation. Agents must also choose kind: question, qa or done.'),
  reply_to_comment_id: replyIdSchema('reply_to_comment_id')
    .describe('For agent replies, the comment ID that invoked the agent. This routes the answer to the requester\'s Important inbox.'),
  reply_to_invocation_id: replyIdSchema('reply_to_invocation_id')
    .describe('For agent replies, the agent Mentioned notification ID that invoked the agent. Use this when the mention was in the task description, which has no comment ID. Routes the answer to the requester\'s Important inbox.'),
}).strict();

const restIdSchema = restIdentifier(z.coerce.number().int().positive());

export const commentsCreateRestRequestSchema = z.looseObject({
  ...commentsCreateRequestSchema.shape,
  id: z.unknown().optional(),
  task_id: restIdSchema,
  ticket_number: restIdentifier(ticketNumberSchema),
  unique_index: restIdSchema,
  project_id: restIdSchema,
  mentions: z.array(z.unknown()).optional(),
  images: z.array(z.string()).optional(),
  dry_run: z.boolean().optional(),
});

export const commentsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/comments',
  request: commentsCreateRequestSchema,
  restRequest: commentsCreateRestRequestSchema,
  response: z.union([
    z.looseObject({ success: z.boolean(), routedTo: z.literal('comments'), visibleToPeople: z.literal(true), url: z.string(), comment: z.looseObject({ id: z.number(), text: z.string(), kind: z.string().nullable() }) }),
    z.looseObject({ success: z.boolean(), routedTo: z.literal('log'), visibleToPeople: z.literal(false), url: z.string(), notice: z.string(), activity: z.looseObject({ id: z.string(), text: z.string() }) }),
    z.looseObject({ success: z.literal(true), dry_run: z.literal(true), valid: z.literal(true), would: z.looseObject({ routedTo: z.enum(['comments', 'log']), task_id: z.number(), text: z.string() }) }),
  ]),
  errorCodes: ['invalid_field', 'missing_field', 'not_found', 'forbidden'] satisfies readonly McpFieldErrorCode[],
} as const;
