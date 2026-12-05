import { z } from "zod";

const idNumber = () =>
  z
    .union([z.number(), z.string()])
    .transform((value) => Number(value))
    .refine((value) => Number.isInteger(value) && value > 0 && value <= 2147483647);

export const positiveIntIdSchema = idNumber();

export const nullablePositiveIntIdSchema = z
  .union([idNumber(), z.null(), z.undefined()])
  .transform((value) => value ?? null);

export const agentChatTargetSchema = z.object({
  projectId: positiveIntIdSchema,
  agentId: z.string().min(1),
});

export const agentChatSessionSchema = z.object({
  sessionId: z.string().min(1).optional(),
  newSession: z.boolean().optional(),
});

export const connectionRevokeSchema = z.object({
  client_id: z.string().min(1),
  agent_id: z.string().nullish(),
});

export const calendarSyncSchema = z.object({
  syncEnabled: z.boolean(),
});

export const statusUpdateSchema = z.object({
  projectId: positiveIntIdSchema,
  range: z.string().nullish(),
});

export const sectionAutoAssignSchema = z
  .object({
    sectionId: positiveIntIdSchema,
    autoAssignUserId: nullablePositiveIntIdSchema,
    autoAssignAgentId: z
      .union([z.string(), z.number(), z.null(), z.undefined()])
      .transform((value) =>
        value === null || value === undefined ? null : String(value),
      ),
  })
  .refine(
    (body) =>
      body.autoAssignAgentId === null ||
      body.autoAssignAgentId.trim().length > 0,
  );

export const taskTemplateSaveSchema = z.object({
  taskId: positiveIntIdSchema,
  name: z.string().optional(),
});

export const taskTemplateUpdateSchema = z.object({
  templateId: positiveIntIdSchema,
  updatedAt: z
    .string()
    .transform((value) => new Date(value))
    .refine((value) => Number.isFinite(value.getTime())),
  name: z.string().refine((value) => value.trim().length > 0),
  title: z.string(),
  descriptionHtml: z.string(),
});

export const taskTemplateDeleteSchema = z.object({
  templateId: positiveIntIdSchema,
});
