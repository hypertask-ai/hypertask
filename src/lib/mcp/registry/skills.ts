import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import { responseObject } from './list-fields';

const skillScopeValuesSchema = z.enum(['user', 'project']);

export const skillScopeSchema = skillScopeValuesSchema
  .default('user')
  .describe("Skill scope: 'user' for a personal skill or 'project' for a project skill");

const skillIdSchema = z.coerce
  .number()
  .int()
  .positive('skill_id must be a positive integer')
  .max(DATABASE_INT_MAX, 'skill_id is too large')
  .describe('Skill ID returned by list_skills');

const projectIdSchema = z.coerce.number().int().positive('project_id must be a positive integer').max(DATABASE_INT_MAX, 'project_id is too large');
const textSchema = z.string();
const nonEmptyTextSchema = z.string().min(1, 'Value cannot be empty');
const enabledSchema = z.boolean().optional().describe('Whether the skill is enabled');
const skillIdRequestSchema = z.strictObject({ skill_id: skillIdSchema });
const skillIdRestRequestSchema = z.object({ skill_id: skillIdSchema });
const skillResponseSchema = z.object({ success: z.literal(true), skill: responseObject() });

const skillRestTextFields = {
  markdown: textSchema.optional(),
  raw_markdown: textSchema.optional(),
  slug: textSchema.optional(),
  name: textSchema.optional(),
  description: textSchema.nullable().optional(),
  argument_hint: textSchema.nullable().optional(),
  body: textSchema.optional(),
};

const skillsListRequestSchema = z.strictObject({
  project_id: projectIdSchema.optional().describe('Project ID. Omit to list personal skills.'),
});

export const skillsListOperation = {
  method: 'GET',
  path: '/api/mcp/skills',
  request: skillsListRequestSchema,
  restRequest: z.object(skillsListRequestSchema.shape),
  response: z.object({ success: z.literal(true), skills: z.array(responseObject()), total: z.number() }),
} as const;

export const skillsGetOperation = {
  method: 'GET',
  path: '/api/mcp/skills/{skill_id}',
  request: skillIdRequestSchema,
  restRequest: skillIdRestRequestSchema,
  response: skillResponseSchema,
} as const;

const skillsCreateRequestSchema = z.strictObject({
  scope: skillScopeSchema,
  project_id: projectIdSchema.optional().describe('Required when scope is project'),
  markdown: nonEmptyTextSchema.optional().describe('Complete SKILL.md content. Use instead of name + slug + body.'),
  name: nonEmptyTextSchema.optional().describe('Skill display name'),
  slug: nonEmptyTextSchema.optional().describe('Invocation slug used as /slug in AI chat or @hyperai comments'),
  body: nonEmptyTextSchema.optional().describe('Skill instruction body'),
  description: textSchema.optional().describe('Short skill description'),
  argument_hint: textSchema.optional().describe('Hint describing accepted arguments'),
  enabled: enabledSchema,
});

const skillsCreateRestRequestSchema = z.object({
  scope: skillScopeSchema,
  project_id: projectIdSchema.optional(),
  ...skillRestTextFields,
  enabled: enabledSchema.default(true),
});

export type SkillsCreateRestRequest = z.infer<typeof skillsCreateRestRequestSchema>;

export const skillsCreateOperation = {
  method: 'POST',
  path: '/api/mcp/skills',
  request: skillsCreateRequestSchema,
  restRequest: skillsCreateRestRequestSchema,
  response: skillResponseSchema,
} as const;

const skillsUpdateRequestSchema = z.strictObject({
  skill_id: skillIdSchema,
  name: nonEmptyTextSchema.optional().describe('Updated skill display name'),
  slug: nonEmptyTextSchema.optional().describe('Updated invocation slug used as /slug in AI chat or @hyperai comments'),
  body: nonEmptyTextSchema.optional().describe('Updated skill instruction body'),
  description: textSchema.optional().describe('Updated short description'),
  argument_hint: textSchema.optional().describe('Updated argument hint'),
  enabled: enabledSchema,
  markdown: nonEmptyTextSchema.optional().describe('Complete updated SKILL.md content'),
});

const skillsUpdateRestRequestSchema = z.object({ ...skillRestTextFields, enabled: enabledSchema });

export type SkillsUpdateRestRequest = z.infer<typeof skillsUpdateRestRequestSchema>;

export const skillsUpdateOperation = {
  method: 'PATCH',
  path: '/api/mcp/skills/{skill_id}',
  request: skillsUpdateRequestSchema,
  restRequest: skillsUpdateRestRequestSchema,
  response: skillResponseSchema,
} as const;

export const skillsDeleteOperation = {
  method: 'DELETE',
  path: '/api/mcp/skills/{skill_id}',
  request: skillIdRequestSchema,
  restRequest: skillIdRestRequestSchema,
  response: z.object({ success: z.literal(true) }),
} as const;

const dryRunSchema = z.boolean().optional().describe('Preview imports without saving them');

const skillsImportRequestSchema = z.strictObject({
  url: z.string().url('url must be a valid GitHub URL').describe('GitHub skill directory URL'),
  scope: skillScopeSchema,
  project_id: projectIdSchema.optional().describe('Required when scope is project'),
  dry_run: dryRunSchema,
  slugs: z
    .array(nonEmptyTextSchema)
    .min(1, 'slugs cannot be empty')
    .optional()
    .describe('Optional skill slugs to import from the GitHub source'),
});

export const skillsImportOperation = {
  method: 'POST',
  path: '/api/mcp/skills/import',
  request: skillsImportRequestSchema,
  restRequest: z.object({
    url: z.string().url(),
    scope: skillScopeValuesSchema,
    project_id: projectIdSchema.optional(),
    dry_run: dryRunSchema.default(false),
    slugs: z.array(textSchema).optional(),
  } satisfies Record<keyof typeof skillsImportRequestSchema.shape, z.ZodType>),
  response: z.object({ success: z.literal(true), skills: z.array(responseObject()), total: z.number().optional() }),
} as const;
