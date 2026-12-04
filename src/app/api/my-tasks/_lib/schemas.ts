import { z } from "zod";

export const VIEW_NAME_ERROR = "A view name between 1 and 80 characters is required";

export const viewNameSchema = z
  .string({ error: VIEW_NAME_ERROR })
  .trim()
  .min(1, { error: VIEW_NAME_ERROR })
  .max(80, { error: VIEW_NAME_ERROR });

export const myTasksIdSchema = z.preprocess((value) => {
  if (value === undefined || value === null) return undefined;
  const id = typeof value === "number" ? value : Number(value);
  return Number.isFinite(id) ? id : undefined;
}, z.number().optional());

export const snoozeUntilSchema = z
  .string({ error: "snoozeUntil must be an ISO date string or null" })
  .nullable()
  .optional();

export const viewConfigPatchSchema = z.record(z.string(), z.unknown(), {
  error: "configPatch must be an object",
});
