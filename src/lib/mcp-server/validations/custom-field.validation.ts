import { z } from 'zod';
import { customFieldsListOperation, customFieldValueSetOperation } from '@/lib/mcp/registry/custom-fields';

export function getListCustomFieldsBaseSchema() {
  return customFieldsListOperation.request;
}

export const ListCustomFieldsInputSchema = getListCustomFieldsBaseSchema();
export type ListCustomFieldsInput = z.infer<
  typeof ListCustomFieldsInputSchema
>;

export function getSetCustomFieldValueBaseSchema() {
  return customFieldValueSetOperation.requestFields;
}

export function getSetCustomFieldValueInputSchema() {
  return customFieldValueSetOperation.request;
}

export const SetCustomFieldValueInputSchema =
  getSetCustomFieldValueInputSchema();
export type SetCustomFieldValueInput = z.infer<
  typeof SetCustomFieldValueInputSchema
>;
