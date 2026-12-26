import { z } from 'zod';
import type { EmptySections, SortingMode, SortingOrder, ViewVisibility } from '@prisma/client';
import type { ListViewItem } from '@/lib/mcp/operations/view/operation';
import type { AppliedViewItem } from '@/lib/mcp/operations/view/[viewId]/operation';
import type { createView, CreateViewFilters, updateView } from '@/lib/mcp/views/services';
import { VIEW_LIST_SORT_FIELDS } from '@/lib/mcp/views/viewRefusal';
import { paginationSchema, sortOrderSchema } from '@/lib/mcp-server/validations/common/pagination';
import { SORTING_MODES, SUBTASK_SETTINGS, type TBoardSortingLevel } from '../../../models/Views/model';
import { responseObject } from './list-fields';

const viewVisibilitySchema = z.enum(['Public', 'Private']);
const viewListSortFieldSchema = z.enum(VIEW_LIST_SORT_FIELDS);
const viewMatchSchema = z.enum(['ALL', 'ANY']).optional();
const labelMatchSchema = z.enum(['ALL', 'ANY', 'HIDE']).optional();
const viewSortingModeSchema = z.enum(SORTING_MODES);
const viewSortingOrderSchema = z.enum(['Ascending', 'Descending']);
const viewSubtaskSettingSchema = z.enum(SUBTASK_SETTINGS).describe(
  'None hides subtasks and their count; Parent shows parent tasks with a subtask count; Flattened shows subtasks as rows; Card shows subtasks on parent cards; Flattened_Card does both.',
).optional();
const viewSortingStackSchema = z
  .array(z.object({ mode: viewSortingModeSchema.exclude(['Manual']), order: viewSortingOrderSchema }).strict())
  .max(2);
const labelNamesSchema = z.array(z.string().min(1)).optional();
const assigneeIdsSchema = z.array(z.union([z.number().int().positive(), z.string().uuid()])).optional();
const setAsDefaultSchema = z.boolean().optional();

const viewSettingFields = {
  board_filters: z.record(z.string(), z.unknown()).optional(),
  visible_section_ids: z.array(z.number().int().positive()).optional(),
  sorting_mode: viewSortingModeSchema.optional(),
  sorting_order: viewSortingOrderSchema.optional(),
  sorting_stack: viewSortingStackSchema.optional(),
  subtask_setting: viewSubtaskSettingSchema,
  set_as_default: setAsDefaultSchema,
};

const checkedByService = <T>() => z.custom<T>().optional();

const restViewSettingFields = {
  visibility: checkedByService<ViewVisibility>(),
  board_filters: z.unknown().optional(),
  visible_section_ids: checkedByService<number[]>(),
  sorting_mode: checkedByService<SortingMode>(),
  sorting_order: checkedByService<SortingOrder>(),
  sorting_stack: checkedByService<TBoardSortingLevel[]>(),
  subtask_setting: viewSubtaskSettingSchema,
  board_empty_sections: checkedByService<EmptySections>(),
  set_as_default: setAsDefaultSchema,
};

const viewsListRequestSchema = z
  .object({
    project_id: z.number().int().positive().optional(),
    visibility: viewVisibilitySchema.optional(),
  })
  .merge(paginationSchema)
  .extend({ sort_by: viewListSortFieldSchema.optional(), sort_order: sortOrderSchema })
  .strict();

const blankAsMissing = (value: unknown) => value || undefined;

const viewsListRestRequestSchema = z.object({
  projectId: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive()).optional(),
  visibility: viewsListRequestSchema.shape.visibility,
  limit: z.string().optional().transform((value) => Math.min(parseInt(value || '50'), 100)),
  offset: z.string().optional().transform((value) => Math.max(parseInt(value || '0'), 0)),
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
    project_id: z.number().int().positive(),
    title: z.string().trim().min(1),
    visibility: viewVisibilitySchema.optional(),
    filters: z
      .object({
        label_names: labelNamesSchema,
        assignee_ids: assigneeIdsSchema,
        match: viewMatchSchema,
        label_match: labelMatchSchema,
      })
      .strict()
      .optional(),
    ...viewSettingFields,
  })
  .strict();

const viewsCreateRestRequestSchema = z.looseObject({
  project_id: z.unknown().optional(),
  projectId: z.unknown().optional(),
  title: z.unknown().optional(),
  filters: checkedByService<CreateViewFilters>(),
  ...restViewSettingFields,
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

const viewIdRequestSchema = z.object({ viewId: z.string().uuid() }).strict();
const viewIdRestRequestSchema = z.object({ viewId: z.string() });

export type ViewIdRestParams = z.infer<typeof viewIdRestRequestSchema>;

const viewsGetResponseSchema = z.object({
  success: z.boolean(),
  view: responseObject<AppliedViewItem>(),
});

export type GetViewResponse = z.infer<typeof viewsGetResponseSchema>;

export const viewsGetOperation = {
  method: 'GET',
  path: '/api/mcp/view/{viewId}',
  request: viewIdRequestSchema,
  restRequest: viewIdRestRequestSchema,
  response: viewsGetResponseSchema,
} as const;

const viewsUpdateFieldsSchema = z
  .object({
    viewId: viewIdRequestSchema.shape.viewId,
    title: z.string().trim().min(1).optional(),
    visibility: viewVisibilitySchema.optional(),
    label_names: labelNamesSchema,
    assignee_ids: assigneeIdsSchema,
    match: viewMatchSchema,
    label_match: labelMatchSchema,
    ...viewSettingFields,
  })
  .strict();

const viewsUpdateRequestSchema = viewsUpdateFieldsSchema.refine(
  (data) => Object.entries(data).some(([field, value]) => field !== 'viewId' && value !== undefined),
  {
    message: 'At least one view field must be provided',
    path: Object.keys(viewsUpdateFieldsSchema.shape).filter((field) => field !== 'viewId'),
  },
);

const viewsUpdateRestRequestSchema = z.looseObject({
  title: z.unknown().optional(),
  label_names: checkedByService<string[]>(),
  assignee_ids: checkedByService<Array<number | string>>(),
  match: viewMatchSchema,
  label_match: labelMatchSchema,
  ...restViewSettingFields,
});

export type UpdateViewRestBody = z.infer<typeof viewsUpdateRestRequestSchema>;

export const viewsUpdateOperation = {
  method: 'PATCH',
  path: '/api/mcp/view/{viewId}',
  requestFields: viewsUpdateFieldsSchema,
  request: viewsUpdateRequestSchema,
  restRequest: viewsUpdateRestRequestSchema,
  response: z.object({
    success: z.boolean(),
    view: responseObject<Awaited<ReturnType<typeof updateView>>>(),
  }),
} as const;

const viewReferenceSchema = z.object({ id: z.string(), title: z.string().nullable(), projectId: z.number() });

export const viewsDeleteOperation = {
  method: 'DELETE',
  path: '/api/mcp/view/{viewId}',
  request: viewIdRequestSchema,
  restRequest: viewIdRestRequestSchema,
  response: z.object({ success: z.boolean(), view: viewReferenceSchema }),
} as const;

const viewsApplyResponseSchema = z.object({
  success: z.boolean(),
  applied_view_id: z.string().nullable(),
  is_default: z.boolean(),
  view: viewReferenceSchema,
});

export type ApplyViewResponse = z.infer<typeof viewsApplyResponseSchema>;

export const viewsApplyOperation = {
  method: 'POST',
  path: '/api/mcp/view/{viewId}/apply',
  request: viewIdRequestSchema,
  restRequest: viewIdRestRequestSchema,
  response: viewsApplyResponseSchema,
} as const;
