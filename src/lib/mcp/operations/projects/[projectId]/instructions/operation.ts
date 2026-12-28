import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { RefusalError, refusalOf, refusalResponse } from "@/lib/api/refusal";
import { internalServerProblem } from "@/lib/api/problemDetails";
import { isDatabaseError } from "@/lib/errors/isDatabaseError";
import { reportMcpOperationCrash } from "@/lib/mcp/operationCrashReport";
import { parseInt32IdOrNaN } from "@/lib/mcp/parseInt32Id";
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard";
import { haiku55ModelEnabled } from "@/app/api/ai/_lib/planGate";
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { assertProjectAccess, withScopedProjectWrite } from "@/app/api/ai/_lib/customInstructions";
import { getAiModelOptionById } from "@/lib/aiModelOptions";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


const updateSchema = z.object({
  custom_instruction: z.string(),
  model_selected: z.string().optional(),
});

function parseProjectId(raw: string): number {
  const projectId = parseInt32IdOrNaN(raw);
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new RefusalError({ status: 400, reason: "invalid_field", field: "projectId", message: "projectId must be a positive integer" });
  }
  return projectId;
}

function instructionsErrorResponse(error: unknown, request: NextRequest, fallback: string) {
  const refusal = refusalOf(error);
  if (refusal) return refusalResponse(refusal);
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return NextResponse.json({ success: false, error: error.message }, { status: 400 });
  }
  if (error instanceof Error && !isDatabaseError(error) && error.message.includes("access denied")) {
    return NextResponse.json({ success: false, error: "Project not found or access denied" }, { status: 403 });
  }
  reportMcpOperationCrash(request, error);
  return internalServerProblem(error, request, fallback);
}

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ projectId: `${ProjectId}` | string }> }
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) return createUnauthorizedResponse();

  try {
    const { projectId: rawProjectId } = await props.params;
    const projectId = parseProjectId(rawProjectId);
    const [, haiku55Enabled] = await Promise.all([
      assertProjectAccess(ctx.user.id as UserId, projectId as ProjectId, ctx.agentId as AgentId | null | undefined, ctx.teamScope),
      haiku55ModelEnabled(ctx.user.id),
    ]);

    const instruction = await prisma.aI_Custom_Instructions.findFirst({
      where: { projectId },
      include: { attachments: true },
      relationLoadStrategy: "join",
    });
    const selected = haiku55Enabled ? getAiModelOptionById(instruction?.model_selected, true) : undefined;
    return NextResponse.json({ success: true, instruction: instruction && selected ? {
      ...instruction, model_selected: selected.id, source_selected: selected.source,
    } : instruction });
  } catch (error) {
    return instructionsErrorResponse(error, request, "Failed to read custom instructions");
  }

  })(request)
}

export async function PUT(
  request: NextRequest,
  props: { params: Promise<{ projectId: `${ProjectId}` | string }> }
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) return createUnauthorizedResponse();
  const roleRefusal = await requireAgentWriteRole(ctx);
  if (roleRefusal) return roleRefusal;

  try {
    const { projectId: rawProjectId } = await props.params;
    const projectId = parseProjectId(rawProjectId);
    await assertProjectAccess(ctx.user.id as UserId, projectId as ProjectId, ctx.agentId as AgentId | null | undefined, ctx.teamScope);

    const input = updateSchema.parse(await request.json());
    const modelOption = getAiModelOptionById(input.model_selected);
    if (input.model_selected !== undefined) {
      if (!modelOption) {
        return NextResponse.json(
          {
            success: false,
            error: `Unknown model_selected "${input.model_selected}"`,
            details: { field: "model_selected", code: "invalid_value" },
          },
          { status: 400 }
        );
      }
    }

    const instruction = await withScopedProjectWrite({ userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }, projectId as ProjectId, async (db) => {
      const existing = await db.aI_Custom_Instructions.findFirst({
        where: { projectId },
        select: { id: true },
      });

      const modelData = modelOption
        ? { model_selected: modelOption.id, source_selected: modelOption.source }
        : {};

      return existing
        ? await db.aI_Custom_Instructions.update({
            where: { id: existing.id, ...(ctx.teamScope != null ? { project: (await import("@/utils/controllers/projects/getAllIncludes")).getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) } : {}) },
            data: {
              customInstruction: input.custom_instruction,
              ...modelData,
              lastUpdatedAt: new Date(),
            },
            include: { attachments: true },
          })
        : await db.aI_Custom_Instructions.create({
            data: {
              projectId,
              customInstruction: input.custom_instruction,
              ...modelData,
            },
            include: { attachments: true },
          });
    });

    return NextResponse.json({ success: true, instruction });
  } catch (error) {
    return instructionsErrorResponse(error, request, "Failed to update custom instructions");
  }

  })(request)
}
