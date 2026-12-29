import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { RefusalError, refusalOf, refusalResponse } from "@/lib/api/refusal";
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { NextRequest, NextResponse } from "next/server";

import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { assertProjectAccess, withScopedProjectWrite } from "@/app/api/ai/_lib/customInstructions";
import {
  assertSkillScopeAccess,
} from "@/app/api/ai/_lib/skillAccess";
import { mcpSkillErrorResponse } from "./skillError";
import {
  MAX_SKILL_BODY_BYTES,
  parseSkillMarkdown,
  slugifySkill,
} from "@/app/api/ai/_lib/skillMarkdown";
import { skillsCreateOperation, skillsListOperation, type SkillsCreateRestRequest } from "@/lib/mcp/registry/skills";
import prisma from "@/lib/prisma";
import {
  visibleBuiltInBoardSkills,
} from "@/lib/ai/builtinBoardSkills";
import { HTPR_7663_SCOPED_AGENT_SKILLS_FLAG, isFeatureEnabled } from "@/lib/flags";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) return createUnauthorizedResponse();
  const userId = ctx.user.id as UserId;

  try {
    const query = skillsListOperation.restRequest.safeParse({ project_id: request.nextUrl.searchParams.get("project_id") || undefined });
    if (!query.success) {
      throw new RefusalError({ status: 400, reason: "invalid_field", field: "project_id", message: "project_id must be a positive integer" });
    }
    const { project_id: projectId } = query.data;
    if (!projectId && ctx.teamScope != null
      && !await isFeatureEnabled(HTPR_7663_SCOPED_AGENT_SKILLS_FLAG, userId).catch(() => false)) {
      throw new RefusalError({ status: 403, reason: "forbidden", message: "Account-global skills access denied" });
    }
    const accessPromise = projectId
      ? assertProjectAccess(userId as UserId, projectId as ProjectId, ctx.agentId as AgentId | null | undefined, ctx.teamScope)
      : Promise.resolve();

    const skillsPromise = prisma.aI_Skill.findMany({
      where: {
        OR: [
          ...(ctx.teamScope != null ? [] : [{ userId, projectId: null }]),
          ...(projectId || ctx.teamScope != null ? [{
            ...(projectId ? { projectId } : {}),
            userId: null,
            project: { is: getProjectWhere(userId, ctx.agentId, ctx.teamScope) },
          }] : []),
        ],
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    const [, skills] = await Promise.all([accessPromise, skillsPromise]);
    const visible = [
      ...skills,
      ...visibleBuiltInBoardSkills(skills.map(skill => skill.slug)),
    ];
    return NextResponse.json({ success: true, skills: visible.map(skill => ({ ...skill, status: skill.enabled ? "enabled" : "disabled" })), total: visible.length });
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal) return refusalResponse(refusal);
    return mcpSkillErrorResponse(error, { userId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope });
  }

  })(request)
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) return createUnauthorizedResponse();
  const roleRefusal = await requireAgentWriteRole(ctx);
  if (roleRefusal) return roleRefusal;
  const userId = ctx.user.id as UserId;

  try {
    const input = skillsCreateOperation.restRequest.parse(await request.json());
    const scope = await assertSkillScopeAccess(userId, input.scope, input.project_id as ProjectId | undefined, { userId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope });
    const parsed = parseCreateInput(input);
    const write = (db: import("@prisma/client").Prisma.TransactionClient) => db.aI_Skill.create({
      data: {
        ...scope,
        ...parsed,
        enabled: input.enabled,
        createdById: userId,
      },
    });
    return await withIdempotentResponse(
      { request, operation: 'create_skill', ctx, projectId: scope.projectId, requestBody: input },
      async () => {
    try {
    const skill = ctx.teamScope != null
      ? await withScopedProjectWrite({ userId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }, scope.projectId! as ProjectId, write)
      : await write(prisma);
    return NextResponse.json({ success: true, skill }, { status: 201 });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "P2002") return mcpSkillErrorResponse(error);
      throw error;
    }
      },
    )
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal) return refusalResponse(refusal);
    return mcpSkillErrorResponse(error, { userId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope });
  }

  })(request)
}

function parseCreateInput(input: SkillsCreateRestRequest) {
  const markdown = input.markdown ?? input.raw_markdown;
  if (markdown) return parseSkillMarkdown(markdown);

  const name = input.name?.trim() || "";
  const slug = slugifySkill(input.slug || name);
  const body = input.body?.trim() || "";
  if (!name) throw new RefusalError({ status: 400, reason: "missing_field", field: "name", message: "Skill name is required" });
  if (!slug) throw new RefusalError({ status: 400, reason: "missing_field", field: "slug", message: "Skill slug is required" });
  if (!body) throw new RefusalError({ status: 400, reason: "missing_field", field: "body", message: "Skill body is required" });
  if (Buffer.byteLength(body, "utf8") > MAX_SKILL_BODY_BYTES) {
    throw new RefusalError({ status: 413, reason: "payload_too_large", field: "body", message: "Skill body exceeds the 64KB limit" });
  }
  return {
    name,
    slug,
    body,
    description: input.description?.trim() || null,
    argumentHint: input.argument_hint?.trim() || null,
  };
}
