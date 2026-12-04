import { z } from "zod";

const MINUTES_ERROR = "minutes must be an integer from 1 to 1440";

export function positiveIntegerId(label: string) {
  const error = `${label} must be a positive integer`;
  return z
    .union([z.number(), z.string()], { error })
    .transform((value) => Number(value))
    .refine((value) => Number.isInteger(value) && value > 0, { error });
}

export const timeMinutesSchema = z
  .number({ error: MINUTES_ERROR })
  .int({ error: MINUTES_ERROR });

export const requiredTimeDateSchema = z
  .string({ error: "date must be a non-empty string" })
  .min(1, { error: "date must be a non-empty string" });

export const optionalTimeDateSchema = z
  .string({ error: "date must be a string" })
  .optional();

export const timeNoteSchema = z
  .string({ error: "note must be a string" })
  .nullish()
  .transform((value) => value ?? undefined);

export const timezoneOffsetMinutesSchema = z
  .number()
  .int()
  .min(-14 * 60)
  .max(14 * 60)
  .optional()
  .catch(undefined);
