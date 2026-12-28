import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
import type { HelpDocsSearchResponse } from '@/lib/help-docs/searchHelpDocs';
import type { ProjectListItem } from '@/lib/mcp/operations/projects/operation';
import type { BoardKnowledgeSearchResponse } from '@/lib/rag/retrieveBoardKnowledge';
import { responseObject } from './list-fields';

const userContextTeamSchema = z.object({ id: z.string(), title: z.string().optional() });
const agentSummarySchema = z.object({ id: z.string(), displayName: z.string() });

const userContextResponseSchema = z.object({
  success: z.literal(true),
  user: z.object({ id: z.number(), email: z.string(), displayName: z.string().optional() }),
  connected_agent: agentSummarySchema.nullish(),
  teams: z.array(userContextTeamSchema).optional(),
  projects: z.array(responseObject<ProjectListItem>()).optional(),
  all_agents: z.array(agentSummarySchema).optional(),
});

export type UserContextTeam = z.infer<typeof userContextTeamSchema>;
export type UserContextResponse = z.infer<typeof userContextResponseSchema>;

export const userContextOperation = {
  method: 'GET',
  path: '/api/mcp/user/context',
  request: z.strictObject({}),
  response: userContextResponseSchema,
} as const;

function isHttpUrlOrEmpty(value: string) {
  if (value === '') return true;
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

const userProfileFieldsSchema = z.strictObject({
  displayName: z
    .string()
    .trim()
    .max(100)
    .refine((value) => !/[<>]/.test(value), 'displayName must not contain < or > characters')
    .optional(),
  photoURL: z.string().trim().refine(isHttpUrlOrEmpty, 'photoURL must be a valid http(s) URL').optional(),
});

type ProfileFields = z.infer<typeof userProfileFieldsSchema>;

const PROFILE_FIELD_REQUIRED_MESSAGE = 'At least one of displayName or photoURL must be provided';
const hasProfileField = (data: ProfileFields) => data.displayName !== undefined || data.photoURL !== undefined;

const userProfileRestRequestSchema = z
  .looseObject(
    {
      displayName: z.string('displayName must be a string').optional(),
      photoURL: z.string('photoURL must be a string').optional(),
    } satisfies Record<keyof ProfileFields, z.ZodType>,
    'Request body must be a JSON object',
  )
  .refine(hasProfileField, PROFILE_FIELD_REQUIRED_MESSAGE);

const userProfileResponseSchema = z.object({
  success: z.literal(true),
  user: z.object({
    id: z.number(),
    email: z.string(),
    displayName: z.string().nullable(),
    photoURL: z.string().nullable(),
  }),
});

export type UserProfileResponse = z.infer<typeof userProfileResponseSchema>;

export const userProfileUpdateOperation = {
  method: 'PATCH',
  path: '/api/mcp/user/profile',
  requestFields: userProfileFieldsSchema,
  request: userProfileFieldsSchema.refine(hasProfileField, {
    message: PROFILE_FIELD_REQUIRED_MESSAGE,
    path: ['displayName', 'photoURL'],
  }),
  restRequest: userProfileRestRequestSchema,
  response: userProfileResponseSchema,
} as const;

export const helpDocsSearchOperation = {
  request: z.object({
    query: z.string().min(1).max(200),
    limit: z.coerce.number().int().min(1).max(6).default(4),
  }),
  response: responseObject<HelpDocsSearchResponse>(),
} as const;

export const ragRetrievalOperation = {
  request: z.object({
    query: z.string().min(1).max(500),
    project_id: z.coerce.number().int().positive().max(DATABASE_INT_MAX).optional(),
    metadata_filters: z.record(z.string(), z.unknown()).optional(),
    limit: z.coerce.number().int().min(1).max(25).default(10),
  }),
  response: responseObject<BoardKnowledgeSearchResponse>(),
} as const;
