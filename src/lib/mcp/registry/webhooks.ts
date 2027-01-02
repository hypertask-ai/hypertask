import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import { AGENT_WEBHOOK_EVENTS } from '@/lib/agentWebhooks/events';
import { responseObject } from './list-fields';
import { databaseIdRange } from './list-params';

const agentWebhookActionSchema = z.enum(['get', 'configure', 'test', 'replay', 'rotate', 'delete']);

export const agentWebhookIdSchema = z
  .string()
  .trim()
  .min(1)
  .describe('Use self with agent credentials, or an owned agent UUID with human credentials.');

export const agentWebhookRequestSchema = z
  .object({
    action: agentWebhookActionSchema.default('get'),
    agent_id: agentWebhookIdSchema,
    url: z.string().trim().url().max(2000).optional(),
    project_id: z.number().int().positive().max(DATABASE_INT_MAX).nullable().optional(),
    events: z.array(z.enum(AGENT_WEBHOOK_EVENTS)).min(1).optional(),
    active: z.boolean().optional(),
    delivery_id: z.string().uuid().optional(),
    auth_header_name: z.string().trim().min(1).max(64).optional(),
    auth_header_value: z.string().min(1).max(2000).optional(),
    bearer_secret: z.string().trim().min(1).max(1990).optional(),
    clear_auth_header: z.boolean().optional(),
  })
  .strict();

const checkedOnSave = z.unknown().optional();

const agentWebhookRestRequestSchema = z
  .strictObject({
    agent_id: agentWebhookIdSchema,
    action: agentWebhookActionSchema
      .exclude(['get', 'delete'], 'action must be configure, test, replay, or rotate')
      .nullish(),
    rotate_secret: checkedOnSave,
    url: checkedOnSave,
    project_id: checkedOnSave,
    events: checkedOnSave,
    active: checkedOnSave,
    delivery_id: checkedOnSave,
    auth_header_name: checkedOnSave,
    auth_header_value: checkedOnSave,
    bearer_secret: checkedOnSave,
    clear_auth_header: checkedOnSave,
  })
  .transform(({ agent_id, action, rotate_secret }) => ({
    agent_id,
    action: action ?? (rotate_secret === true ? ('rotate' as const) : ('configure' as const)),
  }));

const boardWebhookProjectIdSchema = z.coerce
  .number('project_id is required')
  .int('project_id is required')
  .positive('project_id is required')
  .refine(...databaseIdRange('project_id'));

const boardWebhookCreateRestRequestSchema = z.strictObject({
  project_id: boardWebhookProjectIdSchema,
  url: z
    .string('url is required')
    .trim()
    .min(1, { error: 'url is required', abort: true })
    .refine((value) => URL.canParse(value), { error: 'url must be a valid absolute URL', abort: true })
    .refine((value) => new URL(value).protocol === 'https:', { error: 'url must use https', abort: true })
    .max(2000, 'url must be 2000 characters or less'),
  events: z.unknown().optional(),
});

const boardWebhookListRestRequestSchema = z.object({ project_id: boardWebhookProjectIdSchema });

const boardWebhookDeleteRestRequestSchema = z.object({
  id: z.string('id or agent_id is required').trim().min(1, 'id or agent_id is required'),
});

const boardWebhookSchema = z.object({
  id: z.string(),
  projectId: z.number().nullable(),
  url: z.string(),
  events: z.array(z.string()),
  active: z.boolean(),
  secretHint: z.string(),
  createdAt: z.iso.datetime(),
  lastDeliveryAt: z.iso.datetime().nullable(),
  lastDeliveryOk: z.boolean().nullable(),
});

export type BoardWebhook = z.infer<typeof boardWebhookSchema>;

const agentWebhookResponseSchema = z.looseObject({ success: z.literal(true), scope: z.literal('agent') });

const path = '/api/mcp/webhooks';

export const agentWebhookOperation = {
  method: 'POST',
  path,
  request: agentWebhookRequestSchema,
  restRequest: agentWebhookRestRequestSchema,
  response: agentWebhookResponseSchema,
} as const;

export const boardWebhookOperations = {
  list: {
    method: 'GET',
    path,
    restRequest: boardWebhookListRestRequestSchema,
    response: z.object({
      success: z.literal(true),
      projectId: z.number(),
      availableEvents: z.array(z.string()),
      eventDefinitions: responseObject(),
      subscriptions: z.array(boardWebhookSchema),
    }),
  },
  create: {
    method: 'POST',
    path,
    restRequest: boardWebhookCreateRestRequestSchema,
    response: z.object({ success: z.literal(true), subscription: boardWebhookSchema, secret: z.string() }),
  },
  delete: {
    method: 'DELETE',
    path,
    restRequest: boardWebhookDeleteRestRequestSchema,
    response: z.object({ success: z.literal(true), deleted: z.string() }),
  },
} as const;
