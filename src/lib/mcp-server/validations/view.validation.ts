
import { z } from 'zod';
import {
  createTaskIdentificationArraySchema,
  createTaskIdentificationBaseSchema,
} from './common/task-identification';
import {
  viewFilterFields,
  viewsCreateOperation,
  viewSettingFields,
  viewsListOperation,
  viewVisibilitySchema,
} from '@/lib/mcp/registry/views';

export function getGetTasksInputSchema() {
  return createTaskIdentificationArraySchema();
}

export const GetTaskInputSchema = getGetTasksInputSchema();
export type GetTaskInput = z.infer<typeof GetTaskInputSchema>;

export function getGetTasksBaseSchema() {
  return createTaskIdentificationBaseSchema().extend({
    task_id: z.array(z.coerce.number().int().positive()).optional(),
    ticket_number: z.array(createTaskIdentificationBaseSchema().shape.ticket_number).optional(),
  });
}

export function getListViewsInputSchema() {
  return viewsListOperation.request;
}

export const ListViewsInputSchema = getListViewsInputSchema();
export type ListViewInput = z.infer<typeof ListViewsInputSchema>;

export function getViewInputSchema() {
  return z
    .object({
      viewId: z.string().uuid(),
    })
    .strict()
}

export const GetViewInputSchema = getViewInputSchema();
export type GetViewInput = z.infer<typeof ListViewsInputSchema>;

const viewIdSchema = z.string().uuid();

export function getCreateViewInputSchema() {
  return viewsCreateOperation.request;
}

export const CreateViewInputSchema = getCreateViewInputSchema();
export type CreateViewInput = z.infer<typeof CreateViewInputSchema>;

export function getUpdateViewBaseSchema() {
  return z
    .object({
      viewId: viewIdSchema,
      title: z.string().trim().min(1).optional(),
      visibility: viewVisibilitySchema.optional(),
      ...viewFilterFields,
      ...viewSettingFields,
    })
    .strict();
}

export function getUpdateViewInputSchema() {
  return getUpdateViewBaseSchema().refine(
    (data) =>
      data.title !== undefined ||
      data.visibility !== undefined ||
      data.label_names !== undefined ||
      data.assignee_ids !== undefined ||
      data.match !== undefined ||
      data.label_match !== undefined ||
      data.board_filters !== undefined ||
      data.visible_section_ids !== undefined ||
      data.sorting_mode !== undefined ||
      data.sorting_order !== undefined ||
      data.sorting_stack !== undefined ||
      data.subtask_setting !== undefined ||
      data.set_as_default !== undefined,
    {
      message: 'At least one view field must be provided',
      path: [
        'title',
        'visibility',
        'label_names',
        'assignee_ids',
        'match',
        'label_match',
        'board_filters',
        'visible_section_ids',
        'sorting_mode',
        'sorting_order',
        'sorting_stack',
        'subtask_setting',
        'set_as_default',
      ],
    },
  );
}

export const UpdateViewInputSchema = getUpdateViewInputSchema();
export type UpdateViewInput = z.infer<typeof UpdateViewInputSchema>;

export function getDeleteViewInputSchema() {
  return z
    .object({
      viewId: viewIdSchema,
    })
    .strict();
}

export const DeleteViewInputSchema = getDeleteViewInputSchema();
export type DeleteViewInput = z.infer<typeof DeleteViewInputSchema>;

export function getApplyViewInputSchema() {
  return z
    .object({
      viewId: viewIdSchema,
    })
    .strict();
}

export const ApplyViewInputSchema = getApplyViewInputSchema();
export type ApplyViewInput = z.infer<typeof ApplyViewInputSchema>;
