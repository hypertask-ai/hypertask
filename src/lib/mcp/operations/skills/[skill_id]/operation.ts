import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { RefusalError, refusalOf, refusalResponse } from "@/lib/api/refusal";
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";

import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import {
  getAccessibleSkill,
} from "@/app/api/ai/_lib/skillAccess";
import { mcpSkillErrorResponse } from "../skillError";
import {
  MAX_SKILL_BODY_BYTES,
  parseSkillMarkdown,
  slugifySkill,
} from "@/app/api/ai/_lib/skillMarkdown";
import { skillsGetOperation, skillsUpdateOperation, type SkillsUpdateRestRequest } from "@/lib/mcp/registry/skills";
import prisma from "@/lib/prisma";
import { withScopedProjectWrite } from "@/app/api/ai/_lib/customInstructions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ skill_id: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const auth = await authenticate(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const skill = await loadSkill(auth.userId, context, auth);
    return NextResponse.json({ success: true, skill: { ...skill, status: skill.enabled ? "enabled" : "disabled" } });
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal) return refusalResponse(refusal);
    return mcpSkillErrorResponse(error, auth);
  }

  })(request)
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const auth = await authenticate(request, true);
  if (auth instanceof NextResponse) return auth;

  try {
    const skill = await loadSkill(auth.userId, context, auth);
    const input = skillsUpdateOperation.restRequest.parse(await request.json());
    const markdown = input.markdown ?? input.raw_markdown;
    const data = markdown
      ? parseSkillMarkdown(markdown)
      : parseUpdateFields(input, skill.slug);
    const write = async (db: import("@prisma/client").Prisma.TransactionClient) => db.aI_Skill.update({
      where: { id: skill.id, ...(auth.teamScope != null ? { project: { is: (await import("@/utils/controllers/projects/getAllIncludes")).getProjectWhere(auth.userId, auth.agentId, auth.teamScope) } } : {}) },
      data: {
        ...data,
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      },
    });
    const updated = auth.teamScope != null
      ? await withScopedProjectWrite({ userId: auth.userId, agentId: auth.agentId, teamScope: auth.teamScope }, skill.projectId! as ProjectId, write)
      : await write(prisma);
    return NextResponse.json({ success: true, skill: updated });
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal) return refusalResponse(refusal);
    return mcpSkillErrorResponse(error, auth);
  }

  })(request)
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const auth = await authenticate(request, true);
  if (auth instanceof NextResponse) return auth;

  try {
    const skill = await loadSkill(auth.userId, context, auth);
    const remove = async (db: import("@prisma/client").Prisma.TransactionClient) => db.aI_Skill.delete({ where: { id: skill.id, ...(auth.teamScope != null ? { projectId: skill.projectId, project: { is: (await import("@/utils/controllers/projects/getAllIncludes")).getProjectWhere(auth.userId, auth.agentId, auth.teamScope) } } : {}) } });
    if (auth.teamScope != null) await withScopedProjectWrite({ userId: auth.userId, agentId: auth.agentId, teamScope: auth.teamScope }, skill.projectId! as ProjectId, remove);
    else await remove(prisma);
    return NextResponse.json({ success: true });
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal) return refusalResponse(refusal);
    return mcpSkillErrorResponse(error, auth);
  }

  })(request)
}

async function authenticate(request: NextRequest, requiresWrite = false) {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) return createUnauthorizedResponse();
  if (requiresWrite) {
    const roleRefusal = await requireAgentWriteRole(ctx);
    if (roleRefusal) return roleRefusal;
  }
  return { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope };
}

async function loadSkill(userId: UserId | number, context: RouteContext, principal: import("@/lib/rag/retrieveBoardKnowledge").BoardKnowledgePrincipal) {
  const params = skillsGetOperation.restRequest.safeParse(await context.params);
  if (!params.success) throw new RefusalError({ status: 400, reason: "invalid_field", field: "skill_id", message: "Invalid skill id" });
  return getAccessibleSkill(userId as UserId, params.data.skill_id, principal);
}

function parseUpdateFields(input: SkillsUpdateRestRequest, currentSlug: string) {
  const data: Record<string, string | null> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new RefusalError({ status: 400, reason: "missing_field", field: "name", message: "Skill name is required" });
    data.name = name;
  }
  if (input.slug !== undefined) {
    const slug = slugifySkill(input.slug);
    if (!slug) throw new RefusalError({ status: 400, reason: "missing_field", field: "slug", message: "Skill slug is required" });
    data.slug = slug;
  } else if (!currentSlug) {
    throw new RefusalError({ status: 400, reason: "missing_field", field: "slug", message: "Skill slug is required" });
  }
  if (input.body !== undefined) {
    const body = input.body.trim();
    if (!body) throw new RefusalError({ status: 400, reason: "missing_field", field: "body", message: "Skill body is required" });
    if (Buffer.byteLength(body, "utf8") > MAX_SKILL_BODY_BYTES) {
      throw new RefusalError({ status: 413, reason: "payload_too_large", field: "body", message: "Skill body exceeds the 64KB limit" });
    }
    data.body = body;
  }
  if (input.description !== undefined) data.description = input.description?.trim() || null;
  if (input.argument_hint !== undefined) data.argumentHint = input.argument_hint?.trim() || null;
  return data;
}
