import { z } from 'zod';
import { inboxArchiveOperation, inboxListOperation, inboxUnarchiveOperation } from '../../mcp/registry/inbox';
import { createTaskIdentificationBaseSchema } from './common/task-identification';

export function getMoveTaskToInboxBaseSchema() {
  return createTaskIdentificationBaseSchema().extend({
    user_id: z
      .number()
      .int()
      .positive()
      .describe('The project member whose inbox receives the task. Required.'),
  });
}

export function getMoveTaskToInboxInputSchema() {
  return getMoveTaskToInboxBaseSchema()
    .refine(
      (data) => {
        const hasTaskId = data.task_id !== undefined;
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
        const methodCount = [
          data.task_id !== undefined,
          data.ticket_number !== undefined,
          data.unique_index !== undefined,
        ].filter(Boolean).length;
        return methodCount <= 1;
      },
      {
        message: 'Cannot provide multiple task identification methods. Use one of: task_id, ticket_number, or (project_id + unique_index).',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    );
}

export const MoveTaskToInboxInputSchema = getMoveTaskToInboxInputSchema();
export type MoveTaskToInboxInput = z.infer<typeof MoveTaskToInboxInputSchema>;

export function getInboxListBaseSchema() {
  return inboxListOperation.requestFields;
}

export function getInboxListInputSchema() {
  return inboxListOperation.request;
}

export const InboxListInputSchema = getInboxListInputSchema();
export type InboxListInput = z.infer<typeof InboxListInputSchema>;

export function getInboxArchiveInputSchema() {
  return inboxArchiveOperation.request;
}

export const InboxArchiveInputSchema = getInboxArchiveInputSchema();
export type InboxArchiveInput = z.infer<typeof InboxArchiveInputSchema>;

export function getInboxUnarchiveInputSchema() {
  return inboxUnarchiveOperation.request;
}

export const InboxUnarchiveInputSchema = getInboxUnarchiveInputSchema();
export type InboxUnarchiveInput = z.infer<typeof InboxUnarchiveInputSchema>;
