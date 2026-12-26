import { z } from 'zod';
import type { createCustomField, getCustomFieldsForProject, upsertCustomFieldValue } from '@/utils/controllers/customFields';
import { responseObject } from './list-fields';

const customFieldTypes = ['Number', 'Text', 'Select', 'Date'] as const;

const positiveIdSchema = (field: 'project_id' | 'task_id') => {
  const message = `${field} must be a positive integer`;
  return z.int(message).positive(message);
};

const customFieldsListRequestSchema = z
  .object({
    project_id: z.coerce
      .number()
      .int()
      .positive('project_id must be a positive integer')
      .describe('Numeric ID of the board/project whose fields should be listed.'),
  })
  .strict();

const customFieldsListRestRequestSchema = z.object({
  project_id: z.string().trim().regex(/^\d+$/).transform(Number).pipe(positiveIdSchema('project_id')),
} satisfies Record<keyof typeof customFieldsListRequestSchema.shape, z.ZodType>);

export const customFieldsListOperation = {
  method: 'GET',
  path: '/api/mcp/custom-fields',
  request: customFieldsListRequestSchema,
  restRequest: customFieldsListRestRequestSchema,
  response: z.object({
    success: z.literal(true),
    projectId: z.number(),
    customFields: z.array(responseObject<Awaited<ReturnType<typeof getCustomFieldsForProject>>[number]>()),
  }),
} as const;

const nameMessage = 'name is required and must be a non-empty string';
const optionsMessage = 'options must be an array of objects with non-empty id and label strings';
const optionTextSchema = z.string(optionsMessage).regex(/\S/, optionsMessage);

const customFieldsCreateRequestSchema = z.object({
  project_id: positiveIdSchema('project_id'),
  name: z.string(nameMessage).regex(/\S/, nameMessage),
  type: z.enum(customFieldTypes, `type must be one of: ${customFieldTypes.join(', ')}`).default('Number'),
  options: z
    .array(
      z.object({ id: optionTextSchema, label: optionTextSchema, color: z.string(optionsMessage).optional() }, optionsMessage),
      optionsMessage,
    )
    .optional(),
});

export const customFieldsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/custom-fields',
  request: customFieldsCreateRequestSchema,
  restRequest: customFieldsCreateRequestSchema,
  response: z.object({
    success: z.literal(true),
    customField: responseObject<Awaited<ReturnType<typeof createCustomField>>>(),
    message: z.string(),
  }),
} as const;

const customFieldValueSchema = z
  .union([z.string(), z.number().finite(), z.null()], {
    error: ({ input }) => (input === undefined ? 'value is required' : 'value must be a string, finite number, or null'),
  })
  .describe('Value to write. Select fields accept an option ID or label; null or an empty string clears the value.');

const oneFieldIdentifier = ({ field_id, field_name }: { field_id?: string; field_name?: string }) =>
  (field_id === undefined) !== (field_name === undefined);

const oneFieldIdentifierMessage = 'Provide exactly one of field_id or field_name';

const customFieldValueSetFieldsSchema = z
  .object({
    task_id: z.coerce
      .number()
      .int()
      .positive('task_id must be a positive integer')
      .describe('Numeric ID of the task that receives the field value.'),
    field_id: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('ID of an existing custom field on the task\'s board.'),
    field_name: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Name of a custom field on the task\'s board. A missing field is auto-created as a Number field when setting a non-empty value.'
      ),
    value: customFieldValueSchema,
  })
  .strict();

const customFieldValueSetRequestSchema = customFieldValueSetFieldsSchema.refine(oneFieldIdentifier, {
  message: oneFieldIdentifierMessage,
  path: ['field_id', 'field_name'],
});

const blankTextAsMissingSchema = z
  .unknown()
  .transform((value) => (typeof value === 'string' ? value.trim() || undefined : undefined))
  .optional();

const customFieldValueSetRestRequestSchema = z
  .object({
    task_id: positiveIdSchema('task_id'),
    field_id: blankTextAsMissingSchema,
    field_name: blankTextAsMissingSchema,
    value: z.unknown().optional(),
  })
  .refine(oneFieldIdentifier, { message: oneFieldIdentifierMessage, path: ['field_id'] })
  .pipe(
    z.object({
      task_id: z.number(),
      field_id: z.string().optional(),
      field_name: z.string().optional(),
      value: customFieldValueSchema,
    }),
  );

const customFieldValueResponseSchema = z.object({
  success: z.literal(true),
  taskId: z.number(),
  customField: z.object({ id: z.string(), name: z.string(), type: z.string() }).nullable(),
  customFieldValue: responseObject<NonNullable<Awaited<ReturnType<typeof upsertCustomFieldValue>>>>().nullable(),
  deleted: z.literal(true).optional(),
});

export const customFieldValueSetOperation = {
  method: 'POST',
  path: '/api/mcp/custom-fields/value',
  requestFields: customFieldValueSetFieldsSchema,
  request: customFieldValueSetRequestSchema,
  restRequest: customFieldValueSetRestRequestSchema,
  response: customFieldValueResponseSchema,
} as const;

function customFieldIssueCode(issue: z.core.$ZodIssue, value: unknown) {
  if (issue.code === 'custom') return 'invalid_field_combination';
  if (value === undefined) return 'missing_field';
  return issue.code === 'invalid_value' ? 'invalid_value' : 'invalid_type';
}

export function describeCustomFieldIssue({ issues: [issue] }: z.ZodError, body: object) {
  const field = String(issue.path[0]);
  return { message: issue.message, field, code: customFieldIssueCode(issue, Reflect.get(body, field)) };
}
