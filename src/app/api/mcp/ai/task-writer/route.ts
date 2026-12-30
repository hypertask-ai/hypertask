import { AccountSkillAccessError } from "@/app/api/ai/_lib/skillAccess";
import { wrapMcpRoute, reportServerFault, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { classifySafeProviderError } from "@/app/api/ai/_lib/aiFunding";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { AgentId, UserId } from "@/lib/ids";

import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { errorMessage } from "@/app/api/ai/_lib/editorAi";
import {
  AiFeatureDisabledError,
  ProjectAccessError,
  taskWriterRequestSchema,
} from "@/app/api/ai/_lib/taskWriterRun";
import { generateTaskWriterDraft } from "@/app/api/ai/_lib/taskWriterDraft";
import { reportAiRequestError } from "@/app/api/ai/_lib/aiErrorReport";
import { OWN_KEY_NO_CREDIT_ERROR_NAME } from "@/lib/ai/ownKeyNoCredit";

async function isAllowanceLimitMessage(message: string) {
  if (!message.includes("AI allowance")) return false;
  const { SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE } = await import("@/lib/aiAllowancePolicy");
  return message === SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const requestSchema = z
  .object({
    project_id: z.coerce.number().int().positive().max(2_147_483_647),
    prompt: z.string().min(1),
    mode: z.enum(["task_writer", "write_with_ai"]).default("task_writer"),
    task_ids: z.array(z.coerce.number().int().positive().max(2_147_483_647)).optional().default([]),
    task_title: z.string().optional().default(""),
    task_description: z.string().optional().default(""),
    custom_instructions: z.string().optional().default(""),
  })
  .strict();

function formatTaskWriterRequestError(error: unknown): string {
  if (!(error instanceof z.ZodError)) return "Invalid request: Request body is not valid JSON";
  const [issue] = error.issues;
  const detail = issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message;
  return `Invalid request: ${detail}`;
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request) as (McpAuthContext & { agentId: AgentId | null }) | null;
  if (!ctx) return createUnauthorizedResponse();
  const userId = ctx.user.id as UserId;

  let input: z.infer<typeof requestSchema>;
  try {
    input = requestSchema.parse(await request.json());
  } catch (error) {
    if (error instanceof AccountSkillAccessError) return NextResponse.json({ success: false, error: error.message }, { status: 403 });
    return NextResponse.json(
      { success: false, error: formatTaskWriterRequestError(error) },
      { status: 400 }
    );
  }

  try {
    const body = taskWriterRequestSchema.parse({
      projectId: input.project_id,
      PROMPT: input.prompt,
      aiMode: input.mode === "task_writer" ? "AiTaskWriter" : "WriteWithAI",
      taskIds: input.task_ids,
      taskTitle: input.task_title,
      taskDescription: input.task_description,
      customInstructions: input.custom_instructions,
    });
    const draft = await generateTaskWriterDraft(body, userId, ctx.agentId, undefined, ctx.teamScope);
    if (!draft.success) {
      reportServerFault(request, new Error(draft.error));
      return NextResponse.json(
        { success: false, error: draft.error },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      html: draft.html,
      ...(draft.labelIds ? { labelIds: draft.labelIds } : {}),
      ...(draft.customFields?.length ? { customFields: draft.customFields } : {}),
      title: draft.title,
      priority: draft.priority,
      estimate: draft.estimate,
      mode: input.mode,
      model: draft.model,
      provider: draft.provider,
      skills: draft.skills,
    });
  } catch (error) {
    if (error instanceof AccountSkillAccessError) return NextResponse.json({ success: false, error: error.message }, { status: 403 });
    if (error instanceof ProjectAccessError) {
      return NextResponse.json(
        { success: false, error: "Permission error", message: error.message },
        { status: 403 }
      );
    }
    if (
      error instanceof AiFeatureDisabledError ||
      (error instanceof Error &&
        (error.name === "AiGatewayKeyRequiredError" ||
          error.name === "AiPlanAccessError"))
    ) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 403 }
      );
    }
    if (error instanceof Error && error.name === OWN_KEY_NO_CREDIT_ERROR_NAME) {
      return NextResponse.json({ success: false, error: error.message }, { status: 402 });
    }
    const message = errorMessage(error);
    if (await isAllowanceLimitMessage(message)) {
      console.warn("[mcp/ai/task-writer] refused: included AI allowance used up");
      return NextResponse.json({ success: false, error: message }, { status: 429 });
    }
    await reportAiRequestError({
      url: "/api/mcp/ai/task-writer",
      stage: "request",
      error,
    });
    const errorClass = classifySafeProviderError(error);
    console.error("[mcp/ai/task-writer] error", errorClass);
    if (errorClass !== "provider_error") {
      return NextResponse.json({ success: false, error: "AI service is temporarily unavailable" }, { status: 502 });
    }
    reportServerFault(request, error);
    return NextResponse.json({ success: false, error: "Failed to generate ticket text" }, { status: 500 });
  }

  })(request)
}
