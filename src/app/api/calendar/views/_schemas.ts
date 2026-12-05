import { SortingMode, SortingOrder } from "@prisma/client";
import { z } from "zod";

const databaseId = z.number().int().positive().max(2147483647);
const ids = z.array(databaseId).max(100);
const numbers = z.array(z.number().refine(Number.isInteger)).max(100);
const strings = z.array(z.string().max(100)).max(100);

export const calendarViewFields = {
  title: z.string().refine((value) => value.trim().length >= 2 && value.trim().length <= 60),
  visibility: z.enum(["Public", "Private"]),
  projectIds: ids.refine((values) => new Set(values).size === values.length),
  taskFilters: z.object({
    assignedToMe: z.boolean(),
    updatedBy: ids,
    createdBy: ids,
    priority: numbers,
    assignees: ids,
    assigneeAgents: strings,
    updatedByAgents: strings,
    labels: strings,
    size: numbers,
    matchFilters: z.enum(["ALL", "ANY"]),
  }).strict(),
  settings: z.object({
    weekStartsOn: z.enum(["monday", "sunday"]),
    showWeekends: z.boolean(),
    view: z.enum(["week", "month", "day"]),
  }).strict(),
  sort: z.object({
    mode: z.enum(SortingMode),
    order: z.enum(SortingOrder),
  }).strict().nullable(),
};
