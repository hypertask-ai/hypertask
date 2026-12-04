import { z } from "zod";

export const positiveIntegerIdSchema = z
  .union([z.number(), z.string()])
  .transform((value) => Number(value))
  .refine((value) => Number.isInteger(value) && value > 0 && value <= 2147483647);

export const customFieldIdSchema = z
  .union([z.string(), z.number()], { error: "fieldId required" })
  .transform((value) => String(value).trim())
  .refine((value) => value.length > 0, { error: "fieldId required" });

export const customFieldNameSchema = z
  .string({ error: "Custom field name must be a string" })
  .min(1, { error: "Custom field name is required" });

export const customFieldTypeNameSchema = z.string().min(1);

export const customFieldOptionsSchema = z.array(
  z.object({
    id: z.string(),
    label: z.string(),
    color: z.string().optional(),
  }),
);

export const customFieldIdListSchema = z.array(
  z.union([z.string(), z.number()]).transform((value) => String(value)),
);

export const customFieldValueSchema = z
  .union([z.string(), z.number()])
  .nullable();
