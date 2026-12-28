import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import type { Agent, User } from "@prisma/client";
import type { AgentId, UserId } from "@/lib/ids";
import { generateText } from "ai";
import { configureAiModelUsage } from "./modelProvider";
import type { ModelUsageContext } from "./modelProviderTypes";
import { filterOneImagePass } from "./editorAi";
import { prepareTaskWriterRun, type TaskWriterRequest } from "./taskWriterRun";
import { extractTaskWriterProperties, hasUsableTaskWriterDraft, TASK_WRITER_EMPTY_DRAFT_MESSAGE } from "./taskWriterProperties";
import { taskTitleFromBrief } from "@/lib/ai/taskWriterDuplicateGuard";
import { ownKeyNoCreditRefusal } from "@/lib/ai/ownKeyNoCredit";

export async function generateTaskWriterDraft(
  body: TaskWriterRequest,
  userId: UserId | User["id"],
  agentId?: AgentId | Agent["id"] | null,
  abortSignal?: AbortSignal,
  teamScope?: AgentTokenTeamScope | null,
  onPrepared?: () => Promise<void>,
) {
  const startedAt = Date.now();
  const {
    selected,
    instructions,
    messages,
    allowedImgSrcs,
    skills,
    usageTaskId,
    validateDraft,
    customFieldDefinitions,
    boardLabelIds,
    brainLabels,
    urgentNote,
  } = await prepareTaskWriterRun(body, userId as UserId, agentId as AgentId | null | undefined, teamScope);
  const preparedAt = Date.now();

  configureAiModelUsage(selected.model, {
    userId,
    teamId: selected.teamId,
    projectId: body.projectId,
    taskId: usageTaskId,
    agentId: agentId,
    provider: selected.usageProvider,
    feature: "task-writer",
    reasoningFeature: "task-writer",
  } as ModelUsageContext);
  abortSignal?.throwIfAborted();
  await onPrepared?.();
  abortSignal?.throwIfAborted();
  const generationStartedAt = Date.now();
  const { text } = await generateText({
    experimental_download: downloadWithoutBrotli,
    model: selected.model,
    instructions,
    messages,
    tools: selected.tools,
    maxRetries: 2,
    providerOptions: selected.providerOptions,
    ...selected.settings,
    ...(abortSignal ? { abortSignal } : {}),
  }).catch(async (error: unknown) => {
    throw (await ownKeyNoCreditRefusal(selected.usageProvider, error, userId as UserId)) ?? error;
  });

  const generatedAt = Date.now();
  const filtered = allowedImgSrcs
    ? filterOneImagePass(text, allowedImgSrcs).emit
    : text;
  const fieldTools = customFieldDefinitions ? await import("@/lib/ai/taskWriterCustomFields") : null;
  const fieldDraft = fieldTools?.readTaskWriterCustomFields(filtered);
  const draftHtml = fieldDraft?.html ?? filtered;
  const properties =
    body.aiMode === "AiTaskWriter"
      ? extractTaskWriterProperties(draftHtml, {
          boardLabelIds,
          brainLabels,
          forceUrgent: urgentNote,
          fallbackTitle:
            body.taskTitle.trim() || taskTitleFromBrief(body.PROMPT),
        })
      : { title: null, description: draftHtml };

  const parsedAt = Date.now();
  console.info("[ai/task-writer] stages", {
    projectId: body.projectId,
    requestKind: body.requestKind,
    model: selected.modelId,
    prepareMs: Math.round(preparedAt - startedAt),
    writerMs: Math.round(generatedAt - generationStartedAt),
    ...(onPrepared ? { publishMs: Math.round(generationStartedAt - preparedAt) } : {}),
    parseMs: Math.round(parsedAt - generatedAt),
    totalMs: Math.round(parsedAt - startedAt),
  });

  if (validateDraft && !hasUsableTaskWriterDraft(properties.description)) {
    return { success: false as const, error: TASK_WRITER_EMPTY_DRAFT_MESSAGE };
  }

  return {
    success: true as const,
    ...(fieldDraft && customFieldDefinitions?.length ? { customFields: fieldTools!.validateTaskWriterCustomFields(customFieldDefinitions, fieldDraft.customFields) } : {}),
    ...("labelIds" in properties && properties.labelIds ? { labelIds: properties.labelIds } : {}),
    ...(brainLabels ? { brainLabelIds: [...brainLabels.ids] } : {}),
    html: properties.description,
    title: properties.title,
    priority: "priority" in properties ? properties.priority : undefined,
    estimate: "estimate" in properties ? properties.estimate : undefined,
    model: selected.modelId,
    provider: selected.usageProvider,
    skills: skills.map((skill) => ({ slug: skill.slug, name: skill.name })),
  };
}
