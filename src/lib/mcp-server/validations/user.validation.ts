import type { z } from 'zod';
import { userProfileUpdateOperation } from '@/lib/mcp/registry/user';

export function getUpdateProfileBaseSchema() {
  return userProfileUpdateOperation.requestFields;
}

export const UpdateProfileInputSchema = userProfileUpdateOperation.request;

export function getUpdateProfileInputSchema() {
  return UpdateProfileInputSchema;
}

export type UpdateProfileInput = z.infer<typeof UpdateProfileInputSchema>;
