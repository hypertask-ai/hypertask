import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { reportError } from "@/lib/errors/reportError";
import { NextRequest, NextResponse } from "next/server";
import { generateText } from "ai";

import {
  createPromptForTiptapForwardSlash,
  errorMessage,
  extractHtmlBlocks,
  getCurrentUserFromCookies,
  normalizeTiptapOutput,
  reattachHtmlBlocks,
  selectTiptapModel,
} from "@/app/api/ai/_lib/editorAi";
import { getProjectTeamProviderContext } from "@/app/api/ai/_lib/providerGate";
import { isAiFeatureEnabled } from "@/lib/systemModelLadder";
import { resolveAiUsageTaskId } from "@/app/api/ai/_lib/currentTaskContext";
import { projectAccessWhere } from "@/app/api/ai/_lib/taskWriterRun";
import prisma from "@/lib/prisma";
import type { AgentId, ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import { tiptapForwardSlashRequestSchema } from "./requestSchema";
import { warnIfAllowanceRefused } from "@/app/api/ai/_lib/allowanceRefusal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return withAgentScopeRequest(request, () => tiptapForwardslash(request));
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function tiptapForwardslash(request: NextRequest) {
  const cookieUser = await getCurrentUserFromCookies();
  if (!cookieUser?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [sessionResult, bodyResult] = await Promise.allSettled([
    getSessionUser(request.headers),
    request.json(),
  ]);
  const actingAgentId = settledValue(sessionResult)?.agentId;

  try {
    const parsedBody = tiptapForwardSlashRequestSchema.safeParse(
      settledValue(bodyResult)
    );
    if (!parsedBody.success) {
      return NextResponse.json(
        { error: "Missing or invalid fields" },
        { status: 400 }
      );
    }
    const body = parsedBody.data;

    const project = body.projectId
      ? await prisma.project.findFirst({
          where: {
            id: body.projectId,
            AND: [
              projectAccessWhere(cookieUser.id as UserId, actingAgentId as AgentId | null | undefined),
              projectContentAccessWhere(cookieUser.id),
            ],
          },
          select: { id: true },
        })
      : null;
    if (body.projectId && !project) {
      return NextResponse.json(
        { error: "Project not found or access denied" },
        { status: 403 },
      );
    }
    const usageProjectId = project?.id ?? null;
    const [teamContextResult, usageTaskResult] = await Promise.allSettled([
      getProjectTeamProviderContext(usageProjectId as ProjectId | null, cookieUser.id as UserId),
      resolveAiUsageTaskId({
        taskId: body.taskId,
        projectId: usageProjectId,
        userId: cookieUser.id,
      }),
    ]);
    const teamContext = settledValue(teamContextResult) as { projectId: ProjectId | null; teamId: TeamId | null; settings: unknown };
    const usageTaskId = settledValue(usageTaskResult);
    if (!isAiFeatureEnabled("improveWriting", teamContext.settings)) {
      return NextResponse.json(
        { error: "This AI feature is turned off for your team" },
        { status: 403 },
      );
    }

    const { stripped, blocks } = extractHtmlBlocks(body.content);

    const selected = await selectTiptapModel({
      projectId: usageProjectId as ProjectId | null,
      taskId: usageTaskId as TaskId | null,
      userId: cookieUser.id as UserId,
      teamContext,
    });
    const { text } = await generateText({
      experimental_download: downloadWithoutBrotli,
      model: selected.model,
      instructions: createPromptForTiptapForwardSlash(
        body.command,
        stripped,
        body.instruction,
      ),
      prompt:
        body.command === "WriteContent"
          ? "Write the requested content."
          : `Follow the provided instructions for the following content: ${stripped}`,
      maxRetries: 2,
      providerOptions: selected.providerOptions,
      ...selected.settings,
    });

    return NextResponse.json(
      {
        corrected_html: reattachHtmlBlocks(
          normalizeTiptapOutput(stripped, text),
          blocks
        ),
      },
      { status: 200 }
    );
  } catch (error) {
    const allowanceMessage = warnIfAllowanceRefused(error, "ai/tiptap-forwardslash");
    if (allowanceMessage) return NextResponse.json({ error: allowanceMessage }, { status: 429 });
    await reportError({
      message: "AI request failed",
      url: "/api/ai/tiptap-forwardslash",
      source: "handled",
      fingerprintKey: "ai-request:/api/ai/tiptap-forwardslash:request",
      extra: { stage: "request" },
    });
    console.error("[ai/tiptap-forwardslash] error");
    return NextResponse.json(
      { error: "An internal error occurred. Please try again later." },
      { status: 500 }
    );
  }
}
