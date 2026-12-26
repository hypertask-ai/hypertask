
import { z } from 'zod';
import {
  skillScopeSchema,
  skillsCreateOperation,
  skillsDeleteOperation,
  skillsGetOperation,
  skillsImportOperation,
  skillsListOperation,
  skillsUpdateOperation,
} from '../../mcp/registry/skills';

export { skillScopeSchema };

function normalizeText(value: string): string {
  return value.trim().replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  return value === undefined ? undefined : normalizeText(value);
}

function addScopeIssues(
  data: { scope: 'user' | 'project'; project_id?: number },
  ctx: z.RefinementCtx
): void {
  if (data.scope === 'project' && data.project_id === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'project_id is required when scope is project',
      path: ['project_id'],
    });
  }
}

export function getListSkillsBaseSchema() {
  return skillsListOperation.request;
}

export const ListSkillsInputSchema = getListSkillsBaseSchema();
export type ListSkillsInput = z.infer<typeof ListSkillsInputSchema>;

export function validateAndSanitizeListSkillsInput(input: unknown): ListSkillsInput {
  return ListSkillsInputSchema.parse(input);
}

export function getGetSkillBaseSchema() {
  return skillsGetOperation.request;
}

export const GetSkillInputSchema = getGetSkillBaseSchema();
export type GetSkillInput = z.infer<typeof GetSkillInputSchema>;

export function validateAndSanitizeGetSkillInput(input: unknown): GetSkillInput {
  return GetSkillInputSchema.parse(input);
}

export function getCreateSkillBaseSchema() {
  return skillsCreateOperation.request;
}

export function getCreateSkillInputSchema() {
  return getCreateSkillBaseSchema().superRefine((data, ctx) => {
    addScopeIssues(data, ctx);

    const hasMarkdown = data.markdown !== undefined;
    const hasStructuredField =
      data.name !== undefined || data.slug !== undefined || data.body !== undefined;

    if (!hasMarkdown && !hasStructuredField) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide markdown or name + slug + body',
        path: ['markdown'],
      });
    }

    if (hasMarkdown && hasStructuredField) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Use either markdown or name + slug + body, not both',
        path: ['markdown'],
      });
    }

    if (!hasMarkdown) {
      for (const field of ['name', 'slug', 'body'] as const) {
        if (data[field] === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `${field} is required when markdown is not provided`,
            path: [field],
          });
        }
      }
    }
  });
}

export const CreateSkillInputSchema = getCreateSkillInputSchema();
export type CreateSkillInput = z.infer<typeof CreateSkillInputSchema>;

export function validateAndSanitizeCreateSkillInput(input: unknown): CreateSkillInput {
  const validated = CreateSkillInputSchema.parse(input);
  return {
    ...validated,
    markdown: normalizeOptionalText(validated.markdown),
    name: normalizeOptionalText(validated.name),
    slug: normalizeOptionalText(validated.slug),
    body: normalizeOptionalText(validated.body),
    description: normalizeOptionalText(validated.description),
    argument_hint: normalizeOptionalText(validated.argument_hint),
  };
}

export function getUpdateSkillBaseSchema() {
  return skillsUpdateOperation.request;
}

export function getUpdateSkillInputSchema() {
  return getUpdateSkillBaseSchema().refine(
    (data) =>
      data.name !== undefined ||
      data.slug !== undefined ||
      data.body !== undefined ||
      data.description !== undefined ||
      data.argument_hint !== undefined ||
      data.enabled !== undefined ||
      data.markdown !== undefined,
    {
      message: 'At least one skill field must be provided',
      path: ['name', 'slug', 'body', 'description', 'argument_hint', 'enabled', 'markdown'],
    }
  );
}

export const UpdateSkillInputSchema = getUpdateSkillInputSchema();
export type UpdateSkillInput = z.infer<typeof UpdateSkillInputSchema>;

export function validateAndSanitizeUpdateSkillInput(input: unknown): UpdateSkillInput {
  const validated = UpdateSkillInputSchema.parse(input);
  return {
    ...validated,
    name: normalizeOptionalText(validated.name),
    slug: normalizeOptionalText(validated.slug),
    body: normalizeOptionalText(validated.body),
    description: normalizeOptionalText(validated.description),
    argument_hint: normalizeOptionalText(validated.argument_hint),
    markdown: normalizeOptionalText(validated.markdown),
  };
}

export function getDeleteSkillBaseSchema() {
  return skillsDeleteOperation.request;
}

export const DeleteSkillInputSchema = getDeleteSkillBaseSchema();
export type DeleteSkillInput = z.infer<typeof DeleteSkillInputSchema>;

export function validateAndSanitizeDeleteSkillInput(input: unknown): DeleteSkillInput {
  return DeleteSkillInputSchema.parse(input);
}

export function getImportSkillsBaseSchema() {
  return skillsImportOperation.request;
}

export function getImportSkillsInputSchema() {
  return getImportSkillsBaseSchema().superRefine((data, ctx) => {
    addScopeIssues(data, ctx);
  });
}

export const ImportSkillsInputSchema = getImportSkillsInputSchema();
export type ImportSkillsInput = z.infer<typeof ImportSkillsInputSchema>;

export function validateAndSanitizeImportSkillsInput(input: unknown): ImportSkillsInput {
  const validated = ImportSkillsInputSchema.parse(input);
  return {
    ...validated,
    url: validated.url.trim(),
    slugs: validated.slugs?.map(normalizeText),
  };
}
