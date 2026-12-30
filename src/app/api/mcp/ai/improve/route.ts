import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { reportError } from "@/lib/errors/reportError";
import { NextRequest, NextResponse } from "next/server";
import { generateText } from "ai";
import { z } from "zod";

import { requestSchema } from "@/app/api/mcp/ai/improve/schema";
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { requestErrorMessage } from '@/lib/mcp/requestErrorMessage'
import {
  createPromptForTiptapForwardSlash,
  extractHtmlBlocks,
  normalizeTiptapOutput,
  reattachHtmlBlocks,
  selectTiptapModel,
} from "@/app/api/ai/_lib/editorAi";
import { getProjectTeamProviderContext } from "@/app/api/ai/_lib/providerGate";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { isAiFeatureEnabled } from "@/lib/systemModelLadder";
import { toEditableHtml } from "@/app/api/mcp/ai/improve/plainText";
import prisma from "@/lib/prisma";
import type { AgentId, ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import { resolveAiUsageTaskId } from "@/app/api/ai/_lib/currentTaskContext";
import { warnIfAllowanceRefused } from "@/app/api/ai/_lib/allowanceRefusal";
import { reportAiRequestError } from "@/app/api/ai/_lib/aiErrorReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) return createUnauthorizedResponse();
  const userId = ctx.user.id as UserId;

  let input: z.infer<typeof requestSchema>;
  try {
    input = requestSchema.parse(await request.json());
  } catch (error) {
    return NextResponse.json(
      { success: false, error: requestErrorMessage(error) },
      { status: 400 }
    );
  }

  try {
    const project = await prisma.project.findFirst({
      where: {
        id: input.project_id,
        ...projectContentAccessWhere(userId, ctx.agentId, ctx.teamScope),
      },
      select: { id: true },
    });
    if (!project) {
      return NextResponse.json(
        { success: false, error: "Project not found or access denied" },
        { status: 403 }
      );
    }
    const usageTaskId = await resolveAiUsageTaskId({
      taskId: input.task_id,
      projectId: input.project_id,
      userId,
      agentId: ctx.agentId, teamScope: ctx.teamScope,
    });
    if (input.task_id && usageTaskId === null) {
      return NextResponse.json(
        { success: false, error: "Task not found in this project" },
        { status: 400 },
      );
    }

    const teamContext = await getProjectTeamProviderContext(
      input.project_id as ProjectId,
      userId, ctx.agentId as AgentId | null, ctx.teamScope
    ) as { projectId: ProjectId | null; teamId: TeamId | null; settings: unknown };
    if (!isAiFeatureEnabled("improveWriting", teamContext.settings)) {
      return NextResponse.json(
        { success: false, error: "This AI feature is turned off for your team" },
        { status: 403 }
      );
    }

    const inputHtml = toEditableHtml(input.text);
    const { stripped, blocks } = extractHtmlBlocks(inputHtml);

    const selected = await selectTiptapModel({
      projectId: input.project_id as ProjectId,
      taskId: usageTaskId as TaskId | null,
      agentId: ctx.agentId as AgentId | null,
      userId,
      teamContext, teamScope: ctx.teamScope,
    });
    const { text } = await generateText({
      experimental_download: downloadWithoutBrotli,
      model: selected.model,
      instructions: createPromptForTiptapForwardSlash(input.command, stripped),
      prompt: `Follow the provided instructions for the following content: ${stripped}`,
      maxRetries: 2,
      providerOptions: selected.providerOptions,
      ...selected.settings,
    });

    return NextResponse.json({
      success: true,
      html: reattachHtmlBlocks(normalizeTiptapOutput(stripped, text), blocks),
      command: input.command,
      model: selected.modelId,
    });
  } catch (error) {
    const allowanceMessage = warnIfAllowanceRefused(error, "mcp/ai/improve");
    if (allowanceMessage) return NextResponse.json({ success: false, error: allowanceMessage }, { status: 429 });
    await reportAiRequestError({
      url: "/api/mcp/ai/improve",
      stage: "request",
      error,
      });
    console.error("[mcp/ai/improve] error");
    return NextResponse.json(
      { success: false, error: "An internal error occurred. Please try again later." },
      { status: 500 }
    );
  }

  })(request)
}
