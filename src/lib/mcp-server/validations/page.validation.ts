
import { z } from 'zod';
import {
  pageIdentifierSchema,
  pagesCreateOperation,
  pagesGetOperation,
  pagesListOperation,
  pagesSearchOperation,
  pagesUpdateOperation,
  pagesVersionsOperation,
} from '../../mcp/registry/pages';

type PageIdentifier = z.infer<typeof pageIdentifierSchema>;

function validatePageIdentifierAlias(
  data: { id?: PageIdentifier; page_id?: PageIdentifier },
  ctx: z.RefinementCtx
) {
  if (data.id === undefined && data.page_id === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Provide page_id or id; both field names are accepted',
      path: ['page_id'],
    });
  } else if (
    data.id !== undefined &&
    data.page_id !== undefined &&
    data.id !== data.page_id
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'page_id and id must identify the same page when both are provided',
      path: ['page_id', 'id'],
    });
  }
}

function normalizePageIdentifierAlias<
  T extends { id?: PageIdentifier; page_id?: PageIdentifier },
>(data: T): Omit<T, 'id' | 'page_id'> & { id: PageIdentifier } {
  const { id, page_id, ...rest } = data;
  return {
    ...rest,
    id: id ?? page_id!,
  };
}

export function getCreatePageInputSchema() {
  return pagesCreateOperation.request
    .refine(
      (data) => {
        const methodCount = [
          data.task_id !== undefined,
          data.ticket_number !== undefined,
          data.unique_index !== undefined,
        ].filter(Boolean).length;
        return methodCount === 1;
      },
      {
        message: 'Provide exactly one of task_id, ticket_number, or (project_id + unique_index)',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    )
    .refine(
      (data) => data.unique_index === undefined || data.project_id !== undefined,
      {
        message: 'project_id is required when using unique_index',
        path: ['project_id'],
      }
    );
}

export const CreatePageInputSchema = getCreatePageInputSchema();
export type CreatePageInput = z.infer<typeof CreatePageInputSchema>;

export function getGetPageInputSchema() {
  return getGetPageBaseSchema()
    .superRefine(validatePageIdentifierAlias)
    .transform(normalizePageIdentifierAlias);
}

export function getGetPageBaseSchema() {
  return pagesGetOperation.request;
}

export const GetPageInputSchema = getGetPageInputSchema();
export type GetPageInput = z.infer<typeof GetPageInputSchema>;

export function getUpdatePageInputSchema() {
  return getUpdatePageBaseSchema()
    .superRefine((data, ctx) => {
      if (data.title === undefined && data.content === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Provide title or content',
          path: ['title'],
        });
      }
    })
    .superRefine(validatePageIdentifierAlias)
    .transform(normalizePageIdentifierAlias);
}

export function getUpdatePageBaseSchema() {
  return pagesUpdateOperation.request;
}

export const UpdatePageInputSchema = getUpdatePageInputSchema();
export type UpdatePageInput = z.infer<typeof UpdatePageInputSchema>;

export function getListPagesInputSchema() {
  return pagesListOperation.request
    .refine(
      (data) => {
        const hasTaskIdentifier =
          data.task_id !== undefined ||
          data.ticket_number !== undefined ||
          data.unique_index !== undefined;
        const hasProjectIdentifier =
          data.project_id !== undefined && data.unique_index === undefined;
        return hasTaskIdentifier !== hasProjectIdentifier;
      },
      {
        message: 'Provide exactly one task identifier or project_id',
        path: ['task_id', 'ticket_number', 'unique_index', 'project_id'],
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
        message: 'Provide only one of task_id, ticket_number, or (project_id + unique_index)',
        path: ['task_id', 'ticket_number', 'unique_index'],
      }
    )
    .refine(
      (data) => data.unique_index === undefined || data.project_id !== undefined,
      {
        message: 'project_id is required when using unique_index',
        path: ['project_id'],
      }
    );
}

export const ListPagesInputSchema = getListPagesInputSchema();
export type ListPagesInput = z.infer<typeof ListPagesInputSchema>;

export function getSearchPagesInputSchema() {
  return pagesSearchOperation.request;
}

export const SearchPagesInputSchema = getSearchPagesInputSchema();
export type SearchPagesInput = z.infer<typeof SearchPagesInputSchema>;

export function getPageHistoryBaseSchema() {
  return pagesVersionsOperation.request;
}

export function getPageHistoryInputSchema() {
  return getPageHistoryBaseSchema()
    .superRefine((data, ctx) => {
      validatePageIdentifierAlias(data, ctx);
      if (data.action === 'restore' && data.version_id === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'version_id is required for restore',
          path: ['version_id'],
        });
      }
    })
    .transform(normalizePageIdentifierAlias);
}

export const PageHistoryInputSchema = getPageHistoryInputSchema();
export type PageHistoryInput = z.infer<typeof PageHistoryInputSchema>;
