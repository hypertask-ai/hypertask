import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { haiku55ModelEnabled } from "@/app/api/ai/_lib/planGate";
import { reportError } from "@/lib/errors/reportError";
import { configureAiModelUsage } from "@/app/api/ai/_lib/modelProvider";
import { renderPrompt } from "@/lib/ai/prompts/registry";
import { NextRequest, NextResponse } from "next/server";
import { htmlToText ,
  loadCurrentTaskContext,
  loadCurrentTaskImages,
  resolveAiUsageTaskId,
} from "@/app/api/ai/_lib/currentTaskContext";
import { generateText, stepCountIs } from "ai";
import { z } from "zod";

import prisma from "@/lib/prisma";
import type { AgentId, CommentId, ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import { isUneditedHyperAiComment } from "@/lib/ai/hyperAiConfirmation";
import {
  createTaskWriterUserContent,
  errorMessage,
  getCurrentUserFromCookies,
  HOUSE_OUTPUT_STYLE,
  retrieveTaskWriterContext,
  selectTaskWriterModel,
} from "@/app/api/ai/_lib/editorAi";
import { createCommentService } from "@/utils/controllers/comments/createCommentService";
import { linkifyTicketRefs } from "@/utils/controllers/comments/linkifyTicketRefs";
import { markAiDetailAnchors } from "@/utils/controllers/comments/ticketRefLinker";
import { sanitizeRichHtml } from "@/utils/helperFunctions/sanitizeRichHtml";
import { resolveSkills } from "@/app/api/ai/_lib/skills";
import {
  aiModelOptions,
  getAiModelDefinition,
  resolveAiModelMention,
} from "@/lib/aiModelOptions";
import { getProjectTeamProviderContext } from "@/app/api/ai/_lib/providerGate";
import { isAiFeatureEnabled } from "@/lib/systemModelLadder";
import { getProjectWhere , taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { verifyCookieIdentity } from "@/lib/auth/cookieIdentity";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { validateMcpAuth } from "@/lib/mcp/auth";
import type { McpAuthContext } from "@/lib/mcp/auth/types";
import {
  createHyperAiTools,
  HYPER_AI_TOOL_COUNT,
} from "@/app/api/ai/_lib/hyperAiTools";
import { warnIfAllowanceRefused } from "@/app/api/ai/_lib/allowanceRefusal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const attachmentSchema = z
  .object({
    fileName: z.string().optional(),
    url: z.string().optional(),
    mimeType: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
  })
  .passthrough();

const byokProviderFlagSchema = z
  .object({
    provider: z.string().optional().nullable(),
    enabled: z.boolean().optional().nullable(),
    ciphertext: z.string().optional().nullable(),
  })
  .passthrough();

const hyperMentionRequestSchema = z.object({
  projectId: z.coerce.number().int().positive(),
  taskId: z.coerce.number().int().positive(),
  text: z.string().min(1),
  sourceType: z.enum(["Description", "Comment"]).default("Description"),
  sourceCommentId: z.coerce.number().int().positive().optional(),
  user_context: z
    .object({
      id: z.coerce.number().int().optional(),
      email: z.string().optional().nullable(),
      displayName: z.string().optional().nullable(),
    })
    .nullable()
    .optional(),
  ownerId: z.coerce.number().int().positive().optional(),
  sourceSelected: z.string().optional(),
  modelSelected: z.string().optional().nullable(),
  modelOptionId: z.string().optional().nullable(),
  modelMentionLabel: z.string().optional().nullable(),
  images64: z.array(attachmentSchema).optional().default([]),
  pdfs64: z.array(attachmentSchema).optional().default([]),
  docx64: z.array(attachmentSchema).optional().default([]),
  byokProviderFlags: z.array(byokProviderFlagSchema).optional().default([]),
}).superRefine((body, ctx) => {
  if (body.sourceType === "Comment" && body.sourceCommentId === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sourceCommentId"],
      message: "sourceCommentId is required for comment mentions",
    });
  }
});

export async function POST(request: NextRequest) {
  return withAgentScopeRequest(request, () => hyperMention(request));
}

async function hyperMention(request: NextRequest) {
  const [cookieUser, sessionUser, cookieIdentity] = await Promise.all([
    getCurrentUserFromCookies(),
    getSessionUser(request.headers),
    verifyCookieIdentity(
      request.cookies.get("nookies_user")?.value,
      request.cookies.get(SESSION_COOKIE)?.value,
    ),
  ]);
  const cookieClaimId = cookieUser?.id ? Number(cookieUser.id) : null;
  const authenticatedSessionUserId =
    cookieIdentity.status === "verified"
      ? cookieIdentity.id
      : sessionUser &&
          (cookieClaimId === null || sessionUser.userId === cookieClaimId)
        ? sessionUser.userId
        : null;
  const sessionBackedUser = authenticatedSessionUserId
    ? await prisma.user.findUnique({
        where: { id: authenticatedSessionUserId },
        select: { id: true, email: true, displayName: true },
      })
    : null;
  const validSessionUser =
    sessionBackedUser &&
    (cookieClaimId === null || cookieClaimId === sessionBackedUser.id)
      ? {
          id: sessionBackedUser.id,
          email: sessionBackedUser.email,
          displayName: sessionBackedUser.displayName ?? undefined,
        }
      : null;
  const hasAuthorization = request.headers.has("Authorization");
  const bearerContext = hasAuthorization
    ? await validateMcpAuth(request) as (McpAuthContext & { agentId: AgentId | null }) | null
    : null;
  const requestUser = hasAuthorization
    ? bearerContext && !bearerContext.agentId && !bearerContext.management
      ? bearerContext.user
      : null
    : validSessionUser;
  if (!requestUser) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const actingAgentId = hasAuthorization ? bearerContext?.agentId : sessionUser?.agentId;

  try {
    const parsedBody = hyperMentionRequestSchema.safeParse(
      await request.json().catch((error: unknown) => {
        console.warn("[ai/hyper-mentioned] request body is not valid JSON", error instanceof Error ? error.name : "unknown");
        return null;
      }),
    );
    if (!parsedBody.success) {
      return NextResponse.json(
        { error: "Invalid HyperAI request" },
        { status: 400 },
      );
    }
    const body = parsedBody.data;
    const [writableTaskResult, sourceCommentResult] = await Promise.allSettled([
      (async () => prisma.task.findFirst({
        where: {
          id: body.taskId,
          projectId: body.projectId,
          deletedAt: null,
          project: taskWriteAccessWhere(requestUser.id),
          AND: [{ project: taskWriteAccessWhere(requestUser.id, actingAgentId) }],
        },
        select: { id: true, userId: true },
      }))(),
      (async () => body.sourceType === "Comment"
        ? prisma.comment.findFirst({
            where: {
              id: body.sourceCommentId,
              taskId: body.taskId,
              creatorId: requestUser.id,
              agentId: null,
              task: { project: taskWriteAccessWhere(requestUser.id, actingAgentId) },
            },
            select: { id: true, text: true, createdAt: true, agentId: true },
          })
        : null)(),
    ]);
    const writableTask = settledValue(writableTaskResult);
    if (!writableTask) {
      return NextResponse.json(
        { error: "Task not found in this project" },
        { status: 404 },
      );
    }
    const taskOwnerId = writableTask.userId ?? body.ownerId;
    if (!taskOwnerId) {
      return NextResponse.json(
        { error: "Task owner not found" },
        { status: 400 },
      );
    }
    const sourceComment = settledValue(sourceCommentResult);
    if (body.sourceType === "Comment" && !sourceComment) {
      return NextResponse.json(
        { error: "Source comment not found or access denied" },
        { status: 403 },
      );
    }
    let sourceMessageId = `description:${body.taskId}`;
    let sourceMessageText = body.text;
    let sourceMessageCreatedAt: Date | null = null;
    if (sourceComment) {
      sourceMessageId = `comment:${sourceComment.id}`;
      sourceMessageText = sourceComment.text;
      sourceMessageCreatedAt = sourceComment.createdAt;
    }
    const [immutableResult, usageTaskResult, teamContextResult, skillResult, haikuResult] = await Promise.allSettled([
      (async () => sourceComment
        ? await isUneditedHyperAiComment({
            commentId: sourceComment.id as CommentId,
            userId: requestUser.id as UserId,
            taskId: body.taskId as TaskId,
            agentId: sourceComment.agentId as AgentId | null,
            text: sourceComment.text,
            createdAt: sourceComment.createdAt,
          })
        : false)(),
      (async () => resolveAiUsageTaskId({
        taskId: body.taskId,
        projectId: body.projectId,
        userId: requestUser.id,
      }))(),
      (async () => getProjectTeamProviderContext(body.projectId as ProjectId, requestUser.id as UserId))(),
      (async () => resolveSkills(sourceMessageText, {
        userId: requestUser.id as UserId,
        projectId: body.projectId as ProjectId,
      }))(),
      (async () => haiku55ModelEnabled(requestUser.id))(),
    ]);
    const sourceMessageImmutable = settledValue(immutableResult);
    const usageTaskId = settledValue(usageTaskResult);
    if (usageTaskId === null) {
      return NextResponse.json(
        { error: "Task not found in this project" },
        { status: 400 },
      );
    }
    const teamContext = settledValue(teamContextResult) as { projectId: ProjectId | null; teamId: TeamId | null; settings: unknown };
    if (teamContext.projectId !== body.projectId) {
      return NextResponse.json(
        { error: "Task not found in this project" },
        { status: 404 },
      );
    }
    if (!isAiFeatureEnabled("hyperAi", teamContext.settings)) {
      return NextResponse.json(
        { error: "This AI feature is turned off for your team" },
        { status: 403 },
      );
    }
    const skillResolution = settledValue(skillResult);
    const haikuEnabled = settledValue(haikuResult);
    const promptText = skillResolution.cleanedText || sourceMessageText;
    const requestedMentionLabel = body.modelMentionLabel?.trim() || null;
    const requestedMention = resolveAiModelMention(requestedMentionLabel, haikuEnabled);
    const selectModel = (useDefault = false) => {
      const useFeatureDefault = useDefault || !requestedMention;
      return selectTaskWriterModel({
        sourceSelected: requestedMention?.modelOption.source,
        modelSelected: requestedMention?.modelOption.id,
        modelOptionId: requestedMention?.modelOption.id,
        byokProviderFlags: body.byokProviderFlags,
        projectId: body.projectId as ProjectId,
        userId: requestUser.id as UserId,
        agentId: bearerContext?.agentId as AgentId | null | undefined ?? null,
        feature: "hyper-mentioned",
        aiFeature: useFeatureDefault ? "hyperAi" : undefined,
        teamContext,
      });
    };
    let mentionModelUnavailable = Boolean(
      requestedMentionLabel && !requestedMention
    );
    let selected: Awaited<ReturnType<typeof selectTaskWriterModel>>;
    try {
      selected = await selectModel();
    } catch (error) {
      if (!requestedMentionLabel) throw error;
      await reportError({
        message: "AI request failed",
        url: "/api/ai/hyper-mentioned",
        source: "handled",
        fingerprintKey: "ai-request:/api/ai/hyper-mentioned:model-fallback",
        extra: { stage: "model-fallback" },
      });
      mentionModelUnavailable = true;
      selected = await selectModel(true);
    }
    const definitionForSelectedModel = (modelId: string) => {
      const option = aiModelOptions.find((candidate) => candidate.model === modelId);
      return option ? getAiModelDefinition(option.modelKey) : undefined;
    };
    if (
      requestedMention &&
      definitionForSelectedModel(selected.modelId)?.key !==
        requestedMention.definition.key
    ) {
      mentionModelUnavailable = true;
      selected = await selectModel(true);
    }
    const accessibleProjects = await prisma.project.findMany({
      where: {
        status: "Normal",
        ...getProjectWhere(requestUser.id),
        AND: [getProjectWhere(requestUser.id, actingAgentId)],
      },
      select: { id: true },
    });
    const accessibleProjectIds = accessibleProjects.map(
      (project) => project.id
    );
    const botUserId = parseInt(process.env.NEXT_PUBLIC_HYPERAI_ID || "332", 10);
    const [currentTaskContext, currentTaskImages, relatedContext, requester, botUser] =
      await Promise.all([
        loadCurrentTaskContext([usageTaskId], requestUser.id, undefined, {
          projectId: body.projectId,
        }),
        loadCurrentTaskImages([body.taskId], requestUser.id),
        retrieveTaskWriterContext({
          projectId: body.projectId as ProjectId,
          projectIds:
            accessibleProjectIds.length > 0
              ? accessibleProjectIds
              : undefined,
          prompt: promptText,
          taskIds: [body.taskId],
        }),
        sessionBackedUser?.id === requestUser.id
          ? sessionBackedUser
          : prisma.user.findUnique({
              where: { id: requestUser.id },
              select: { email: true },
            }),
        prisma.user.findUnique({ where: { id: botUserId } }),
      ]);
    const context = [
      currentTaskContext,
      relatedContext &&
        `=== OTHER PROJECT CONTEXT (may be about DIFFERENT tickets from OTHER BOARDS the user can access — use only for cross-references, never summarise these as if they were the current ticket) ===\n${relatedContext}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    if (!requester) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const tools = createHyperAiTools({
      user: { id: requestUser.id as UserId, email: requester.email },
      actingAgentId: bearerContext?.agentId ?? null,
      projectId: body.projectId as ProjectId,
      taskId: body.taskId as TaskId,
      sourceMessageId,
      sourceMessageText,
      sourceMessageCreatedAt,
      sourceMessageImmutable,
    });

    configureAiModelUsage(selected.model, {
      userId: requestUser.id as UserId,
      teamId: selected.teamId,
      projectId: body.projectId as ProjectId,
      taskId: usageTaskId as TaskId,
      provider: selected.usageProvider,
      feature: "hyper-mentioned",
      reasoningFeature: "hyper-mentioned",
    });
    const result = await generateText({
      experimental_download: downloadWithoutBrotli,
      model: selected.model,
      instructions: renderPrompt("hyper-mentioned-instructions-1", (HOUSE_OUTPUT_STYLE), (HYPER_AI_TOOL_COUNT), (skillResolution.systemPromptAddition
          ? `\n\n${skillResolution.systemPromptAddition}`
          : "")),
      messages: [
        {
          role: "user",
          content: createTaskWriterUserContent(
            `User request:\n${promptText}\n\nHypertask context:\n${context || "(no retrieved context)"}`,
            [
              ...body.images64,
              ...body.pdfs64,
              ...body.docx64,
              ...currentTaskImages,
            ]
          ),
        },
      ],
      tools,
      stopWhen: stepCountIs(12),
      abortSignal: request.signal,
      maxRetries: 2,
      providerOptions: selected.providerOptions,
      ...selected.settings,
    });
    const { text } = result;
    const executedToolNames = result.steps.flatMap((step) =>
      step.toolCalls.map((call) => call.toolName),
    );
    if (executedToolNames.length > 0) {
      console.info("[ai/hyper-mentioned] tool loop complete", {
        projectId: body.projectId,
        taskId: body.taskId,
        userId: requestUser.id,
        steps: result.steps.length,
        tools: executedToolNames,
      });
    }

    if (!botUser) {
      throw new Error("HyperAI user not found");
    }

    const requesterName = requestUser.displayName || "User";
    const requesterId = requestUser.id;
    const sanitizedAiHtml = sanitizeRichHtml(ensureHtmlFragment(text));
    const aiResponse = markAiDetailAnchors(
      await linkifyTicketRefs(sanitizedAiHtml, requestUser.id).catch(
        (err) => {
          console.error("linkifyTicketRefs failed, posting unlinked:", err);
          return sanitizedAiHtml;
        }
      )
    );
    const selectedDefinition = definitionForSelectedModel(selected.modelId);
    const selectedModelLabel =
      selectedDefinition?.label ?? selected.modelId;
    const modelFooter = requestedMentionLabel
      ? `<p><em>— ${escapeHtml(selectedModelLabel)}${
          mentionModelUnavailable
            ? ` (${escapeHtml(requestedMentionLabel)} unavailable)`
            : ""
        }</em></p>`
      : "";
    const commentText =
      `<p><span data-type="mention" class="mention" data-id="${escapeHtml(requesterName)}" data-label="name-${requesterId}" uniqueindex="" projectid="">${escapeHtml(requesterName)}</span> said</p>` +
      `<blockquote>${escapeHtml(htmlToText(sourceMessageText))}</blockquote>` +
      aiResponse +
      modelFooter;

    await createCommentService({
      text: commentText,
      creatorId: botUserId,
      taskId: body.taskId,
      ownerId: taskOwnerId,
      currentUser: botUser,
      accessUserId: requestUser.id,
    });

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    const allowanceMessage = warnIfAllowanceRefused(error, "ai/hyper-mentioned");
    if (allowanceMessage) return NextResponse.json({ error: allowanceMessage }, { status: 429 });
    await reportError({
      message: "AI request failed",
      url: "/api/ai/hyper-mentioned",
      source: "handled",
      fingerprintKey: "ai-request:/api/ai/hyper-mentioned:request",
      extra: { stage: "request" },
    });
    console.error("[ai/hyper-mentioned] error:");
    return NextResponse.json(
      { error: errorMessage(error) },
      { status: 500 }
    );
  }
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

function ensureHtmlFragment(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "<p>Sorry, I could not generate a response.</p>";
  if (/<[a-z][\s\S]*>/i.test(trimmed)) return trimmed;
  return `<p>${escapeHtml(trimmed)}</p>`;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}
