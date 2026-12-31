import type { z } from 'zod';
import { timeActionRequestSchema, timeActionRequestSchemas, timeRequestSchema, timeTaskRequestSchema } from '@/lib/mcp/registry/time';

export const TimeTaskInputSchema = timeTaskRequestSchema;

export function getTimeTaskBaseSchema() {
  return TimeTaskInputSchema;
}

export const TimeBaseSchema = timeRequestSchema;

export function getTimeBaseSchema() {
  return TimeBaseSchema;
}

export { timeActionRequestSchema as TimeActionInputSchema, timeActionRequestSchemas as TIME_ACTION_SCHEMAS };

export type TimeInput = z.infer<typeof TimeBaseSchema>;
