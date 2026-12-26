import type { z } from 'zod';
import { timeRequestSchema, timeTaskRequestSchema } from '@/lib/mcp/registry/time';

export const TimeTaskInputSchema = timeTaskRequestSchema;

export function getTimeTaskBaseSchema() {
  return TimeTaskInputSchema;
}

export const TimeBaseSchema = timeRequestSchema;

export function getTimeBaseSchema() {
  return TimeBaseSchema;
}

export type TimeInput = z.infer<typeof TimeBaseSchema>;
