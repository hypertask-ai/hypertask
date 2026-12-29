import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import type { EmptySections, SortingMode, SortingOrder, ViewVisibility } from '@prisma/client';
import type { ListViewItem } from '@/lib/mcp/operations/view/operation';
import type { createView, CreateViewFilters } from '@/lib/mcp/views/services';
import { VIEW_LIST_SORT_FIELDS } from '@/lib/mcp/views/viewRefusal';
import { paginationSchema, sortOrderSchema } from '@/lib/mcp-server/validations/common/pagination';
import { SORTING_MODES, SUBTASK_SETTINGS, type TBoardSortingLevel } from '../../../models/Views/model';
import { responseObject } from './list-fields';
import { blankAsMissing, strictIdParam, strictLimitParam, strictOffsetParam } from './list-params';

export const viewVisibilitySchema = z.enum(['Public', 'Private']);
const viewListSortFieldSchema = z.enum(VIEW_LIST_SORT_FIELDS);
const viewSortingModeSchema = z.enum(SORTING_MODES);
const viewSortingOrderSchema = z.enum(['Ascending', 'Descending']);
const viewSubtaskSettingSchema = z.enum(SUBTASK_SETTINGS).describe(
  'None hides subtasks and their count; Parent shows parent tasks with a subtask count; Flattened shows subtasks as rows; Card shows subtasks on parent cards; Flattened_Card does both.',
).optional();
const viewSortingStackSchema = z
  .array(z.object({ mode: viewSortingModeSchema.exclude(['Manual']), order: viewSortingOrderSchema }).strict())
  .max(2);
const setAsDefaultSchema = z.boolean().optional();

export const viewFilterFields = {
  label_names: z.array(z.string().min(1)).optional(),
  assignee_ids: z.array(z.union([z.number().int().positive().max(DATABASE_INT_MAX), z.string().uuid()])).optional(),
  match: z.enum(['ALL', 'ANY']).optional(),
  label_match: z.enum(['ALL', 'ANY', 'HIDE']).optional(),
};

export const viewSettingFields = {
  board_filters: z.record(z.string(), z.unknown()).optional(),
  visible_section_ids: z.array(z.number().int().positive().max(DATABASE_INT_MAX)).optional(),
  sorting_mode: viewSortingModeSchema.optional(),
  sorting_order: viewSortingOrderSchema.optional(),
  sorting_stack: viewSortingStackSchema.optional(),
  subtask_setting: viewSubtaskSettingSchema,
  set_as_default: setAsDefaultSchema,
};

const checkedByService = <T>() => z.custom<T>().optional();

const viewsListRequestSchema = z
  .object({
    project_id: z.number().int().positive().max(DATABASE_INT_MAX).optional(),
    visibility: viewVisibilitySchema.optional(),
  })
  .merge(paginationSchema)
  .extend({ sort_by: viewListSortFieldSchema.optional(), sort_order: sortOrderSchema })
  .strict();

const viewsListRestRequestSchema = z.object({
  projectId: strictIdParam('project_id').optional(),
  visibility: viewsListRequestSchema.shape.visibility,
  limit: strictLimitParam(50, 100, DATABASE_INT_MAX),
  offset: strictOffsetParam,
  sort_by: z.preprocess(blankAsMissing, viewListSortFieldSchema.default('lastUsedAt')),
  sort_order: z.preprocess(blankAsMissing, sortOrderSchema.unwrap().default('desc')),
});

const viewsListResponseSchema = z.object({
  success: z.boolean(),
  views: z.array(responseObject<ListViewItem>()),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
});

export type ListViewsResponse = z.infer<typeof viewsListResponseSchema>;

export const viewsListOperation = {
  method: 'GET',
  path: '/api/mcp/view',
  request: viewsListRequestSchema,
  restRequest: viewsListRestRequestSchema,
  response: viewsListResponseSchema,
} as const;

const viewsCreateRequestSchema = z
  .object({
    project_id: z.number().int().positive().max(DATABASE_INT_MAX),
    title: z.string().trim().min(1),
    visibility: viewVisibilitySchema.optional(),
    filters: z.object(viewFilterFields).strict().optional(),
    ...viewSettingFields,
  })
  .strict();

const viewsCreateRestRequestSchema = z.looseObject({
  project_id: z.unknown().optional(),
  projectId: z.unknown().optional(),
  title: z.unknown().optional(),
  filters: checkedByService<CreateViewFilters>(),
  visibility: checkedByService<ViewVisibility>(),
  board_filters: z.unknown().optional(),
  visible_section_ids: checkedByService<number[]>(),
  sorting_mode: checkedByService<SortingMode>(),
  sorting_order: checkedByService<SortingOrder>(),
  sorting_stack: checkedByService<TBoardSortingLevel[]>(),
  subtask_setting: viewSubtaskSettingSchema,
  board_empty_sections: checkedByService<EmptySections>(),
  set_as_default: setAsDefaultSchema,
});

export type CreateViewRestBody = z.infer<typeof viewsCreateRestRequestSchema>;

const viewsCreateResponseSchema = z.object({
  success: z.boolean(),
  view: responseObject<Awaited<ReturnType<typeof createView>>>(),
});

export type CreateViewResponse = z.infer<typeof viewsCreateResponseSchema>;

export const viewsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/view',
  request: viewsCreateRequestSchema,
  restRequest: viewsCreateRestRequestSchema,
  response: viewsCreateResponseSchema,
} as const;
