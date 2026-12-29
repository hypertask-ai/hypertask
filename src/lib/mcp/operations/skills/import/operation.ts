import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { RefusalError, refusalOf, refusalResponse } from "@/lib/api/refusal";
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard";
import { withScopedProjectWrite } from "@/app/api/ai/_lib/customInstructions";
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";

import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import {
  assertSkillScopeAccess,
} from "@/app/api/ai/_lib/skillAccess";
import { mcpSkillErrorResponse } from "../skillError";
import { importSkillsFromGitHub } from "@/app/api/ai/_lib/skillImport";
import { skillsImportOperation } from "@/lib/mcp/registry/skills";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
    const input = skillsImportOperation.restRequest.parse(await request.json());
    const scope = await assertSkillScopeAccess(userId, input.scope, input.project_id as ProjectId | undefined, { userId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope });
    const parsed = await importSkillsFromGitHub(input.url);
    const selected = input.slugs
      ? parsed.filter((skill) => input.slugs?.includes(skill.slug))
      : parsed;
    if (input.dry_run) return NextResponse.json({ success: true, skills: parsed });
    if (selected.length === 0) throw new RefusalError({ status: 400, reason: "invalid_field", field: "slugs", message: "Select at least one skill to import" });

    const writes = (db: import("@prisma/client").Prisma.TransactionClient) => selected.map((skill) => {
        const data = {
          name: skill.name,
          description: skill.description,
          argumentHint: skill.argumentHint,
          body: skill.body,
          sourceUrl: skill.sourceUrl,
          enabled: true,
          createdById: userId,
        };
        return input.scope === "project"
          ? db.aI_Skill.upsert({
              where: {
                projectId_slug: { projectId: scope.projectId as number, slug: skill.slug },
              },
              create: { ...scope, ...data, slug: skill.slug },
              update: data,
            })
          : db.aI_Skill.upsert({
              where: { userId_slug: { userId, slug: skill.slug } },
              create: { ...scope, ...data, slug: skill.slug },
              update: data,
            });
      });
    const skills = ctx.teamScope != null
      ? await withScopedProjectWrite({ userId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }, scope.projectId! as ProjectId, db => Promise.all(writes(db)))
      : await prisma.$transaction(writes(prisma));
    return NextResponse.json({ success: true, skills, total: skills.length });
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal) return refusalResponse(refusal);
    return mcpSkillErrorResponse(error, { userId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope });
  }

  })(request)
}
