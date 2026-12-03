import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { applyTaskWriterDueDate, validateTaskWriterDueDate } from "@/lib/ai/taskWriterDueDate";
import { normalizeTaskWriterTicketType, readTaskWriterTicketType, ticketTypeSafeCut, TICKET_TYPE_HEADER } from "@/lib/ai/taskWriterTicketType";
import { reportError as reportErrorToBoard } from "@/lib/errors/reportError";
import { configureAiModelUsage } from "@/app/api/ai/_lib/modelProvider";
import { NextRequest, NextResponse } from "next/server";
import { generateText, Output, streamText } from "ai";

import {
  createSseErrorResponse,
  errorMessage,
  filterOneImagePass,
  sseFrame,
  SSE_HEADERS,
} from "@/app/api/ai/_lib/editorAi";
import { getDesktopCliTokenUser, logDesktopCliAuthorization } from "@/lib/auth/desktopCliTokenUser";
import { getAiRequestUser } from "@/app/api/ai/_lib/requestUser";
import { normalizeTaskWriterLabels, finalizeTaskWriterLabelIds, forceUrgentPriorityMarker, extractTaskWriterProperties, hasUsableTaskWriterDraft, TASK_WRITER_EMPTY_DRAFT_MESSAGE } from "@/app/api/ai/_lib/taskWriterProperties";
import {
  AiFeatureDisabledError,
  AutoDescriptionSuggestionsDisabledError,
  ProjectAccessError,
  missingRequiredFields,
  prepareTaskWriterRun,
  taskWriterRequestSchema,
  type TaskWriterRequest,
} from "@/app/api/ai/_lib/taskWriterRun";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function isRealErrorEnabled(userId: number) {
  const { HTPR_7077_TASK_WRITER_REAL_ERROR_FLAG, isFeatureEnabled } = await import("@/lib/flags");
  return isFeatureEnabled(HTPR_7077_TASK_WRITER_REAL_ERROR_FLAG, userId);
}

async function isAllowanceLimitMessage(message: string) {
  if (!message.includes("AI allowance")) return false;
  const { DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE, SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE } = await import("@/lib/aiAllowancePolicy");
  return message === SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE || message === DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE;
}

async function logTaskWriterFailure(label: string, error: unknown) {
  if (await isAllowanceLimitMessage(errorMessage(error))) {
    console.warn(`[ai/task-writer] refused: included AI allowance used up (${label})`);
    return true;
  }
  console.error(`[ai/task-writer] ${label}`);
  return false;
}

export async function POST(request: NextRequest) {
  const existingUser = await getAiRequestUser(request);
  const cliSession = existingUser ? null : await getDesktopCliTokenUser(request.headers, "task-writer");
  const requestUser = existingUser ?? cliSession?.user;
  const respond = <T extends Response>(response: T): T => {
    logDesktopCliAuthorization(cliSession ?? (existingUser?.source === "cli-bearer" ? { source: "cli-bearer", userId: existingUser.id } : null), "task-writer", response.status);
    return response;
  };
  if (!requestUser?.id) {
    return respond(createSseErrorResponse("Unauthorized", 401));
  }
  const userId = requestUser.id;
  const reportError = async (payload: Parameters<typeof reportErrorToBoard>[0], error: unknown) => {
    if (await isAllowanceLimitMessage(errorMessage(error))) {
      const { HTPR_7086_SKIP_ALLOWANCE_REPORT_FLAG, isFeatureEnabled } = await import("@/lib/flags");
      if (await isFeatureEnabled(HTPR_7086_SKIP_ALLOWANCE_REPORT_FLAG, userId)) return;
    }
    const refusal = await ownKeyRefusal(error);
    if (refusal) {
      console.warn("[ai/task-writer] refused: own key", { provider: ownKeyProvider, stage: payload.extra?.stage, status: refusal.status });
      return;
    }
    await reportErrorToBoard(payload);
  };
  let ownKeyProvider: string | undefined;
  const ownKeyRefusal = async (error: unknown) => {
    if (!ownKeyProvider) return null;
    const { HTPR_9733_TASK_WRITER_OWN_KEY_REFUSAL_FLAG, isFeatureEnabled } = await import("@/lib/flags");
    if (!(await isFeatureEnabled(HTPR_9733_TASK_WRITER_OWN_KEY_REFUSAL_FLAG, userId))) return null;
    const { ownKeyRefusal: refusalFor } = await import("@/lib/ai/chatStream/errors");
    return refusalFor(ownKeyProvider, error);
  };

  let body: TaskWriterRequest;
  try {
    body = taskWriterRequestSchema.parse(await request.json());
  } catch (error) {
    return respond(NextResponse.json(
      { error: `Invalid request: ${errorMessage(error)}` },
      { status: 400 }
    ));
  }

  try {
    if (missingRequiredFields(body)) {
      return respond(NextResponse.json(
        { error: "Missing required fields" },
        { status: 400 }
      ));
    }

    const { selected, instructions, messages, allowedImgSrcs, usageTaskId, splitTasks, validateDraft, dueDateContext, ticketTypeEnabled, customFieldDefinitions, tasksSchema, boardLabelIds, brainLabels, urgentNote, skills, composeSkillsEnabled } =
      await prepareTaskWriterRun(body, userId);
    if (selected.usageProvider?.startsWith("byok:")) ownKeyProvider = selected.usageProvider;
    let titleOnly = false;
    if (body.requestKind === "auto-title") {
      const { HTPR_8031_AUTO_TITLE_FLAG, isFeatureEnabled } = await import("@/lib/flags");
      titleOnly = await isFeatureEnabled(HTPR_8031_AUTO_TITLE_FLAG, userId);
    }
    let skillsHeader: string | undefined;
    if (composeSkillsEnabled && skills.length) {
      const { HTPR_7319_SKILL_CHAT_FOLLOWUP_FLAG, isFeatureEnabled } = await import("@/lib/flags");
      if (await isFeatureEnabled(HTPR_7319_SKILL_CHAT_FOLLOWUP_FLAG, userId)) {
        const { encodeTaskWriterSkills } = await import("@/lib/ai/taskWriterSkills");
        skillsHeader = encodeTaskWriterSkills(skills.map(({ id, slug, name, updatedAt }) => ({
          id, slug, name, updatedAt: updatedAt.toISOString(),
        })));
      }
    }
    const typeHeaders: Record<string, string> = {
      ...(skillsHeader ? { "X-Task-Writer-Skills": skillsHeader } : {}),
      ...(ticketTypeEnabled ? { [TICKET_TYPE_HEADER]: "enabled" } : {}),
      ...(boardLabelIds ? { "X-Task-Writer-Labels": "enabled" } : {}),
    };
    if (splitTasks) {
      configureAiModelUsage(selected.model, {
        userId, teamId: selected.teamId, projectId: body.projectId,
        taskId: usageTaskId, provider: selected.usageProvider, feature: "task-writer",
        reasoningFeature: "task-writer",
      });
      const result = await generateText({
        experimental_download: downloadWithoutBrotli,
        model: selected.model, instructions, messages, tools: selected.tools,
        maxRetries: 2, providerOptions: selected.providerOptions, ...selected.settings,
        output: Output.object({ schema: tasksSchema }),
      });
      const fieldTools = customFieldDefinitions?.length ? await import("@/lib/ai/taskWriterCustomFields") : null;
      const { tasks } = tasksSchema.parse({ tasks: result.output.tasks.slice(0, 10) });
      return respond(NextResponse.json({ tasks: tasks.map(({ dueDate: modelDueDate, ...draft }) => {
        const { customFields: modelCustomFields, labelIds: modelLabelIds, ...task } = draft as typeof draft & { customFields?: unknown; labelIds?: unknown };
        const customFields = customFieldDefinitions?.length
          ? fieldTools!.validateTaskWriterCustomFields(customFieldDefinitions, modelCustomFields) : [];
        const fieldValues = { ...(customFields.length ? { customFields } : {}), ...(boardLabelIds ? { labelIds: finalizeTaskWriterLabelIds(modelLabelIds, boardLabelIds, brainLabels) } : {}) };
        const filtered = allowedImgSrcs ? filterOneImagePass(task.description, allowedImgSrcs).emit : task.description;
        const typedDescription = ticketTypeEnabled ? normalizeTaskWriterTicketType(filtered) : filtered;
        const description = urgentNote ? forceUrgentPriorityMarker(typedDescription) : typedDescription;
        if (!dueDateContext) return { ...task, description, ...fieldValues };
        const dueDate = validateTaskWriterDueDate(modelDueDate, dueDateContext.today);
        return { ...task, description, ...fieldValues, ...(dueDate ? { dueDate } : {}) };
      }) }, dueDateContext || ticketTypeEnabled || boardLabelIds || skillsHeader
        ? { headers: { ...(dueDateContext ? { "X-Task-Writer-Due-Date": "enabled" } : {}), ...typeHeaders } }
        : undefined));
    }
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let buffer = "";
        let draft = "";
        let streamCompleted = false;
        let streamError: unknown;
        let producedText = false;

        let held = "";
        const enqueueText = (text: string) => {
          if (titleOnly || validateDraft || dueDateContext || ticketTypeEnabled || boardLabelIds || urgentNote) draft += text;
          if (!text || titleOnly || dueDateContext || boardLabelIds || urgentNote) return;
          if (!ticketTypeEnabled) {
            controller.enqueue(encoder.encode(text));
            return;
          }
          held += text;
          const cut = ticketTypeSafeCut(held);
          if (cut > 0) controller.enqueue(encoder.encode(held.slice(0, cut)));
          held = held.slice(cut);
        };
        const enqueueError = (status: "error" | "interrupted", content: string, code?: string) => {
          controller.enqueue(
            encoder.encode(
              sseFrame("error", { type: "error", content, ...(code ? { code } : {}) }) +
                sseFrame("done", { status })
            )
          );
        };

        try {
          configureAiModelUsage(selected.model, {
            userId,
            teamId: selected.teamId,
            projectId: body.projectId,
            taskId: usageTaskId,
            provider: selected.usageProvider,
            feature: "task-writer",
            reasoningFeature: "task-writer",
          });
          const result = streamText({
            experimental_download: downloadWithoutBrotli,
            model: selected.model,
            instructions,
            messages,
            tools: selected.tools,
            maxRetries: 2,
            providerOptions: selected.providerOptions,
            ...selected.settings,
            onError: ({ error }: { error: unknown }) => {
              streamError ??= error;
            },
          });

          for await (const chunk of result.textStream) {
            if (!chunk) continue;
            producedText = true;
            if (allowedImgSrcs) {
              buffer += chunk;
              const filtered = filterOneImagePass(buffer, allowedImgSrcs);
              buffer = filtered.leftover;
              enqueueText(filtered.emit);
            } else {
              enqueueText(chunk);
            }
          }

          if (allowedImgSrcs && buffer) {
            const filtered = filterOneImagePass(buffer, allowedImgSrcs);
            enqueueText(filtered.emit);
          }
          if (titleOnly && streamError !== undefined) throw streamError;
          if (!producedText && streamError !== undefined && await isRealErrorEnabled(userId)) {
            const error = streamError;
            await reportError({
              message: "AI request failed",
              url: "/api/ai/task-writer",
              source: "handled",
              fingerprintKey: "ai-request:/api/ai/task-writer:stream-empty",
              extra: { stage: "stream-empty" },
            }, error);
            const refusal = await ownKeyRefusal(error);
            if (refusal) {
              enqueueError("error", refusal.message, "task-writer-stream-error");
              return;
            }
            await logTaskWriterFailure("stream ended empty after error", error);
            enqueueError("error", errorMessage(error), "task-writer-stream-error");
            return;
          }
          const description = validateDraft && body.aiMode === "AiTaskWriter"
            ? extractTaskWriterProperties(ticketTypeEnabled ? readTaskWriterTicketType(draft).html : draft).description
            : draft;
          const validationContent = titleOnly
            ? extractTaskWriterProperties(draft).title ?? ""
            : description;
          if ((validateDraft || titleOnly) && !hasUsableTaskWriterDraft(validationContent)) {
            enqueueError("error", TASK_WRITER_EMPTY_DRAFT_MESSAGE, "empty-task-writer-draft");
            return;
          }
          if (titleOnly) {
            controller.enqueue(encoder.encode(draft));
          } else if (dueDateContext || boardLabelIds || urgentNote) {
            const labeled = boardLabelIds ? normalizeTaskWriterLabels(draft, boardLabelIds, brainLabels) : draft;
            const urgent = urgentNote ? forceUrgentPriorityMarker(labeled) : labeled;
            const dated = dueDateContext ? applyTaskWriterDueDate(urgent, dueDateContext).html : urgent;
            controller.enqueue(encoder.encode(ticketTypeEnabled ? normalizeTaskWriterTicketType(dated) : dated));
          } else if (ticketTypeEnabled && held) {
            controller.enqueue(encoder.encode(normalizeTaskWriterTicketType(held)));
          }
          streamCompleted = true;
        } catch (error) {
          await reportError({
            message: "AI request failed",
            url: "/api/ai/task-writer",
            source: "handled",
            fingerprintKey: "ai-request:/api/ai/task-writer:stream",
            extra: { stage: "stream" },
          }, error);
          const refusal = await ownKeyRefusal(error);
          if (refusal) {
            enqueueError("error", refusal.message, "task-writer-stream-error");
            return;
          }
          await logTaskWriterFailure("stream error", error);
          enqueueError("error", errorMessage(error));
        } finally {
          if (!streamCompleted) {
          }
          controller.close();
        }
      },
      cancel() {
      },
    });

    const headers = dueDateContext || ticketTypeEnabled || boardLabelIds || skillsHeader
      ? { ...SSE_HEADERS, ...(dueDateContext ? { "X-Task-Writer-Due-Date": "enabled" } : {}), ...typeHeaders }
      : SSE_HEADERS;
    return respond(new Response(stream, { headers }));
  } catch (error) {
    if (
      error instanceof AiFeatureDisabledError ||
      error instanceof AutoDescriptionSuggestionsDisabledError ||
      error instanceof ProjectAccessError ||
      (error instanceof Error &&
        (error.name === "AiGatewayKeyRequiredError" ||
          error.name === "AiPlanAccessError"))
    ) {
      return respond(createSseErrorResponse(error.message, 403));
    }
    await reportError({
      message: "AI request failed",
      url: "/api/ai/task-writer",
      source: "handled",
      fingerprintKey: "ai-request:/api/ai/task-writer:request",
      extra: { stage: "request" },
    }, error);
    const refusal = await ownKeyRefusal(error);
    if (refusal) return respond(NextResponse.json({ error: refusal.message }, { status: refusal.status }));
    const allowanceUsedUp = await logTaskWriterFailure("fatal error", error);
    return respond(NextResponse.json({ error: errorMessage(error) }, { status: allowanceUsedUp ? 429 : 500 }));
  }
}
