import { findSharedAiAllowanceError } from "@/app/api/ai/_lib/allowanceError";
import { fundedBatchAllowed } from "@/app/api/ai/_lib/aiFunding";
import { remainingSpendPathEnabled, teamPlanAllowanceEnabled } from "@/app/api/ai/_lib/planAllowancePolicy";
import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { configureAiModelUsage ,
  gatewayFundingSourceForApiKey,
  gatewayProviderOptionsForModel,
} from "@/app/api/ai/_lib/modelProvider";
import { waitUntil } from "@vercel/functions";
import { generateText } from "ai";

import { getTeamGatewayApiKey, resolveAutomaticAiModel } from "@/app/api/ai/_lib/byokKeys";
import { batchBackgroundAiEnabled } from "@/app/api/ai/_lib/planGate";
import { gatewayCatalogModelSlug } from "@/app/api/ai/_lib/sharedAllowance";
import { batchEligibleFunding, batchEligibleModel, labelTaskContentHash } from "@/lib/ai/batch/batchJobs";
import { submitSmartLabelBatch } from "@/lib/ai/labelClassifierBatch";
import { convertHtmlToText } from "@/app/api/ai/_lib/taskContent";
import { generalConfig } from "@/lib/configs/general.config";
import type { AgentId, ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import {
  LABEL_CLASSIFIER_INSTRUCTIONS,
  LABEL_CLASSIFIER_MAX_OUTPUT_TOKENS,
  labelClassifierPrompt,
  labelClassificationInputHash,
  parseMatchingLabelIds,
  withholdBugFromErrorLog,
  type AiLabelDefinition,
} from "@/lib/ai/labelClassifierOutput";
import prisma from "@/lib/prisma";
import { broadcastBoardChange } from "@/lib/realtime/server";
import {
  persistAgentTaskUpdatedWebhook,
  publishAgentWebhookDeliveries,
} from "@/lib/agentWebhooks/outbox";
import type { IUser } from "@/models/model";
import createLabelActivity from "@/utils/controllers/activities/createLabelActivity";

const BACKFILL_LIMIT = 500;
const BACKFILL_CONCURRENCY = 5;

export { parseMatchingLabelIds } from "@/lib/ai/labelClassifierOutput";
export type { AiLabelDefinition } from "@/lib/ai/labelClassifierOutput";

export type LabelClassifierTask = {
  title: string;
  description: string;
};

type ClassificationSnapshot = { inputHash: string; assigned: boolean };

type ClassifiableTask = {
  id: TaskId;
  title: string;
  description: string | null;
  userId: UserId;
  agentId: AgentId | null;
  projectId: ProjectId;
  updatedAt: Date | null;
  description_: { content: string } | null;
  project: { teamId: TeamId | null };
};

export async function classifyTaskAgainstLabels(
  task: LabelClassifierTask,
  definitions: AiLabelDefinition[],
  tags?: {
    userId?: UserId | null;
    projectId?: ProjectId | null;
    teamId?: TeamId | null;
    taskId?: TaskId | null;
    agentId?: AgentId | null;
  }
): Promise<string[] | null> {
  if (definitions.length === 0) return [];

  if (!tags?.teamId) {
    console.error("[labelClassifier] Skipping inference: task has no owning team");
    return null;
  }

  let gatewayApiKey: string | undefined;
  try {
    gatewayApiKey = await getTeamGatewayApiKey({ trustedTeamId: tags.teamId });
  } catch (error) {
    if (findSharedAiAllowanceError(error)) {
      return null;
    }
    console.error(
      `[labelClassifier] Skipping inference: team gateway key lookup failed for ${tags.teamId}`,
      error,
    );
    return null;
  }
  if (!gatewayApiKey) {
    console.error(
      `[labelClassifier] Skipping inference: no dedicated gateway key for team ${tags.teamId}`,
    );
    return null;
  }

  const model = resolveAutomaticAiModel("gateway", "anthropic/claude-haiku-5.5", gatewayApiKey, {
    haiku55Enabled: true,
    lookup: { trustedTeamId: tags.teamId, projectId: tags.projectId, userId: tags.userId ?? 0 as UserId },
    feature: "smart-label",
  });
  configureAiModelUsage(model, {
    userId: tags?.userId ?? 0 as UserId,
    teamId: tags?.teamId,
    projectId: tags?.projectId,
    taskId: tags?.taskId,
    agentId: tags?.agentId,
    provider: "anthropic",
    feature: "smart-label",
    reasoningFeature: "labels",
  });
  let result;
  try {
    result = await generateText({
      experimental_download: downloadWithoutBrotli,
      model,
      instructions: LABEL_CLASSIFIER_INSTRUCTIONS,
      prompt: labelClassifierPrompt(task, definitions),
      maxRetries: 2,
      maxOutputTokens: LABEL_CLASSIFIER_MAX_OUTPUT_TOKENS,
      providerOptions: gatewayProviderOptionsForModel(
        model,
        "smart-label",
        tags
      ),
    });
  } catch (error) {
    if (findSharedAiAllowanceError(error)) {
      return null;
    }
    throw error;
  }

  const matchingLabelIds = parseMatchingLabelIds(
    result.text.trim(),
    definitions,
  );
  if (matchingLabelIds === null) {
    console.warn(
      "[labelClassifier] Skipping result: model returned unparsable label output",
    );
  }
  return matchingLabelIds;
}

export async function getAiActor(): Promise<IUser> {
  const hyperAi = await prisma.user.findUnique({
    where: { id: generalConfig.hyperAiId },
    select: { id: true, email: true, displayName: true, photoURL: true },
  });
  return (hyperAi ?? {
    id: generalConfig.hyperAiId,
    displayName: "HyperAI",
  }) as IUser;
}

export async function applyAiLabelVerdict({
  taskId,
  projectId,
  definitions,
  matchingLabelIds,
  actor,
  snapshotAt,
  contentHash,
  classificationSnapshot,
}: {
  taskId: TaskId;
  projectId: ProjectId;
  definitions: AiLabelDefinition[];
  matchingLabelIds: string[];
  actor: IUser;
  snapshotAt: Date;
  contentHash?: string;
  classificationSnapshot?: ClassificationSnapshot;
}) {
  const [currentTask, currentLabels] = await Promise.all([
    prisma.task.findFirst({
      relationLoadStrategy: "join",
      where: { id: taskId, projectId, status: "Normal" },
      select: { updatedAt: true, title: true, description: true, description_: { select: { content: true } } },
    }),
    prisma.label.findMany({
      where: {
        id: { in: definitions.map(({ labelId }) => labelId) },
        ai_prompt: { not: null },
      },
      select: { id: true, ai_prompt: true, value: true },
    }),
  ]);
  if (!currentTask?.updatedAt) return;
  if (contentHash) {
    const currentHash = labelTaskContentHash({
      title: currentTask.title,
      description: convertHtmlToText(currentTask.description_?.content || currentTask.description || ""),
    });
    if (currentHash !== contentHash) return "stale";
  } else if (currentTask.updatedAt.getTime() > snapshotAt.getTime()) return;

  const currentPrompts = new Map(
    currentLabels.map(({ id, ai_prompt }) => [id, ai_prompt?.trim()])
  );
  const activeDefinitions = definitions.filter(
    ({ labelId, prompt }) => currentPrompts.get(labelId) === prompt
  );
  if (activeDefinitions.length === 0) return;

  const aiLabelIds = activeDefinitions.map(({ labelId }) => labelId);
  const matchingIds = new Set(matchingLabelIds);
  const result = await prisma.$transaction(async (tx) => {
    const lockedTasks = contentHash
      ? await tx.$queryRaw<Array<{ id: number }>>`
      SELECT "id"
      FROM "Task"
      WHERE "id" = ${taskId}
        AND "projectId" = ${projectId}
        AND "status" = 'Normal'
      FOR UPDATE
    `
      : await tx.$queryRaw<Array<{ id: number }>>`
      SELECT "id"
      FROM "Task"
      WHERE "id" = ${taskId}
        AND "projectId" = ${projectId}
        AND "status" = 'Normal'
        AND "updatedAt" <= ${snapshotAt}
      FOR UPDATE
    `;
    if (lockedTasks.length === 0) {
      return { changed: false, deliveryIds: [] as string[] };
    }
    if (contentHash) {
      const locked = await tx.task.findUnique({
        relationLoadStrategy: "join",
        where: { id: taskId },
        select: { title: true, description: true, description_: { select: { content: true } } },
      });
      if (!locked) return { changed: false, deliveryIds: [] as string[] };
      if (
        labelTaskContentHash({
          title: locked.title,
          description: convertHtmlToText(locked.description_?.content || locked.description || ""),
        }) !== contentHash
      ) {
        return "stale" as const;
      }
    }

    const labelsBefore = await tx.taskLabel.findMany({
      relationLoadStrategy: "join",
      where: { taskId },
      include: { label: true },
    });
    const aiLabelIdSet = new Set(aiLabelIds);
    const existing = labelsBefore.filter(({ labelId }) => aiLabelIdSet.has(labelId));
    if (classificationSnapshot) {
      const definition = activeDefinitions[0];
      if (activeDefinitions.length !== 1 || !definition ||
          classificationSnapshot.inputHash !== labelClassificationInputHash({
            title: currentTask.title,
            description: convertHtmlToText(currentTask.description_?.content || currentTask.description || ""),
          }, definition) || existing.some(({ labelId }) => labelId === definition.labelId) !== classificationSnapshot.assigned) {
        return { changed: false, deliveryIds: [] as string[] };
      }
      const lockedLabels = await tx.$queryRaw<Array<{ ai_prompt: string | null }>>`
        SELECT "ai_prompt" FROM "Label" WHERE "id" = ${definition.labelId} FOR SHARE
      `;
      if (lockedLabels[0]?.ai_prompt?.trim() !== definition.prompt) return { changed: false, deliveryIds: [] as string[] };
    }
    const existingIds = new Set(existing.map(({ labelId }) => labelId));
    const toRemove = existing.filter(({ labelId }) => !matchingIds.has(labelId));
    const removedIds = new Set(toRemove.map(({ labelId }) => labelId));
    const matchedToAdd = aiLabelIds.filter(
      (labelId) => matchingIds.has(labelId) && !existingIds.has(labelId)
    );
    const toAdd = withholdBugFromErrorLog(
      matchedToAdd,
      new Map(currentLabels.map(({ id, value }) => [id, value])),
      labelsBefore
        .filter(({ labelId }) => !removedIds.has(labelId))
        .map(({ label }) => label.value),
    );

    for (const labelId of toAdd) {
      const taskLabel = await tx.taskLabel.upsert({
        relationLoadStrategy: "join",
        where: { taskId_labelId: { taskId, labelId } },
        create: { taskId, labelId },
        update: {},
        include: { label: true },
      });
      await createLabelActivity({
        userObj: actor,
        toTaskLabel: taskLabel,
        taskId,
        status: "Assigned",
        transaction: tx,
      });
    }

    for (const taskLabel of toRemove) {
      await tx.taskLabel.deleteMany({
        where: { taskId, labelId: taskLabel.labelId },
      });
      await createLabelActivity({
        userObj: actor,
        toTaskLabel: taskLabel,
        taskId,
        status: "Removed",
        transaction: tx,
      });
    }

    if (classificationSnapshot) {
      const definition = activeDefinitions[0];
      const matches = matchingIds.has(definition.labelId);
      const applied = (existingIds.has(definition.labelId) && !removedIds.has(definition.labelId)) || toAdd.includes(definition.labelId);
      if (matches === applied) {
        await tx.aiLabelClassification.upsert({
          where: { taskId_labelId: { taskId, labelId: definition.labelId } },
          create: { taskId, labelId: definition.labelId, inputHash: classificationSnapshot.inputHash, matches },
          update: { inputHash: classificationSnapshot.inputHash, matches },
          select: { taskId: true },
        });
      }
    }
    if (toAdd.length === 0 && toRemove.length === 0) {
      return { changed: false, deliveryIds: [] as string[] };
    }

    const labelsAfter = await tx.taskLabel.findMany({
      relationLoadStrategy: "join",
      where: { taskId },
      include: { label: true },
    });
    const deliveryIds = await persistAgentTaskUpdatedWebhook(tx, {
      taskId,
      actor: {
        userId: actor.id as UserId,
        displayName: actor.displayName,
      },
      changes: {
        labels: {
          from: labelsBefore.map(({ label }) => ({ id: label.id, value: label.value })),
          to: labelsAfter.map(({ label }) => ({ id: label.id, value: label.value })),
        },
      },
    });
    return { changed: true, deliveryIds };
  });

  if (result === "stale") return result;
  const { changed, deliveryIds } = result;
  if (changed) {
    try {
      await publishAgentWebhookDeliveries(deliveryIds);
    } catch (error) {
      console.warn("[labelClassifier] agent task.updated queue publish failed; outbox sweep will retry", error);
    }
    void broadcastBoardChange(projectId, { originUserId: actor.id as UserId });
  }
  return undefined;
}

export async function classifyLabelItemInstantly(
  taskId: TaskId,
  projectId: ProjectId,
  definitions: AiLabelDefinition[],
) {
  const [taskResult, actorResult] = await Promise.allSettled([
    (async () => await prisma.task.findFirst({
      relationLoadStrategy: "join",
      where: { id: taskId, projectId, status: "Normal" },
      select: {
        id: true,
        title: true,
        description: true,
        userId: true,
        agentId: true,
        projectId: true,
        updatedAt: true,
        description_: { select: { content: true } },
        project: { select: { teamId: true } },
      },
    }) as ClassifiableTask | null)(),
    (async () => getAiActor())(),
  ]);
  if (taskResult.status === "rejected") throw taskResult.reason;
  const task = taskResult.value;
  if (!task?.updatedAt) return;
  if (actorResult.status === "rejected") throw actorResult.reason;
  await classifyTaskWithDefinitions({
    task,
    definitions,
    actor: actorResult.value,
    snapshotAt: task.updatedAt,
  });
}

async function classifyTaskWithDefinitions({
  task,
  definitions,
  actor,
  snapshotAt,
  classificationSnapshot,
}: {
  task: ClassifiableTask;
  definitions: AiLabelDefinition[];
  actor: IUser;
  snapshotAt: Date;
  classificationSnapshot?: ClassificationSnapshot;
}) {
  const matchingLabelIds = await classifyTaskAgainstLabels(
    {
      title: task.title,
      description: convertHtmlToText(
        task.description_?.content || task.description || ""
      ),
    },
    definitions,
    {
      userId: task.userId,
      projectId: task.projectId,
      teamId: task.project.teamId,
      taskId: task.id,
      agentId: task.agentId,
    }
  );
  if (matchingLabelIds === null) return;
  await applyAiLabelVerdict({
    taskId: task.id as TaskId,
    projectId: task.projectId,
    definitions,
    matchingLabelIds,
    actor,
    snapshotAt,
    contentHash: classificationSnapshot ? labelTaskContentHash({
      title: task.title,
      description: convertHtmlToText(task.description_?.content || task.description || ""),
    }) : undefined,
    classificationSnapshot,
  });
}

export async function classifyNewTaskAiLabels(taskId: TaskId, projectId: ProjectId) {
  const [labelsPickedByCreator, preloadedLabels] = await Promise.all([
    prisma.taskLabel.findMany({
      where: { taskId },
      select: { labelId: true },
    }),
    prisma.label.findMany({
      where: { projectId, ai_prompt: { not: null } },
      select: { id: true, ai_prompt: true },
    }),
  ]);
  await classifyTaskAiLabels(
    taskId,
    projectId,
    new Set(labelsPickedByCreator.map(({ labelId }) => labelId)),
    { skipAgentCreated: true, preloadedLabels },
  );
}

export function scheduleClassifyTaskAiLabels(taskId: TaskId, projectId: ProjectId, agentId?: AgentId | null) {
  waitUntil(classifyTaskAiLabels(taskId, projectId, new Set(), { agentId }).catch(console.error));
}

export function scheduleClassifyNewTaskAiLabels(taskId: TaskId, projectId: ProjectId) {
  waitUntil(classifyNewTaskAiLabels(taskId, projectId).catch(console.error));
}

export function scheduleBackfillAiLabel(labelId: string, userId?: UserId) {
  waitUntil(backfillAiLabel(labelId, userId).catch(console.error));
}

export async function classifyTaskAiLabels(
  taskId: TaskId,
  projectId: ProjectId,
  labelIdsLeftToCreator: ReadonlySet<string> = new Set(),
  trigger?: {
    agentId?: AgentId | null;
    skipAgentCreated?: boolean;
    preloadedLabels?: Array<{ id: string; ai_prompt: string | null }>;
  },
) {
  if (trigger?.agentId) return;
  const labels = trigger?.preloadedLabels ?? await prisma.label.findMany({
    where: { projectId, ai_prompt: { not: null } },
    select: { id: true, ai_prompt: true },
  });
  const definitions = labels
    .map(({ id, ai_prompt }) => ({ labelId: id, prompt: ai_prompt?.trim() ?? "" }))
    .filter(({ labelId, prompt }) => prompt.length > 0 && !labelIdsLeftToCreator.has(labelId));
  if (definitions.length === 0) return;

  const findTask = async () => await prisma.task.findFirst({
    relationLoadStrategy: "join",
    where: { id: taskId, projectId, status: "Normal" },
    select: {
      id: true,
      title: true,
      description: true,
      userId: true,
      agentId: true,
      projectId: true,
      updatedAt: true,
      description_: { select: { content: true } },
      project: { select: { teamId: true } },
    },
  }) as ClassifiableTask | null;
  let task: ClassifiableTask | null;
  let actor: IUser;
  if (trigger?.skipAgentCreated) {
    task = await findTask();
    if (!task?.updatedAt || task.agentId) return;
    actor = await getAiActor();
  } else {
    const [taskResult, actorResult] = await Promise.allSettled([
      findTask(),
      (async () => getAiActor())(),
    ]);
    if (taskResult.status === "rejected") throw taskResult.reason;
    task = taskResult.value;
    if (!task?.updatedAt) return;
    if (actorResult.status === "rejected") throw actorResult.reason;
    actor = actorResult.value;
  }
  await classifyTaskWithDefinitions({
    task,
    definitions,
    actor,
    snapshotAt: task.updatedAt,
  });
}

async function trySmartLabelBatch(
  userId: UserId | undefined,
  label: { id: string; prompt: string },
  tasks: Array<ClassifiableTask & { classificationSnapshot?: ClassificationSnapshot }>,
): Promise<boolean> {
  try {
    if (userId == null || !(await batchBackgroundAiEnabled(userId))) return false;
    const teamId = tasks[0]?.project.teamId;
    if (!teamId) return false;
    const gatewayKey = await getTeamGatewayApiKey({ trustedTeamId: teamId });
    if (!gatewayKey) return false;
    const [holdsResult, allowanceResult] = await Promise.allSettled([
      (async () => typeof remainingSpendPathEnabled === "function" && await remainingSpendPathEnabled(teamId).catch((error: unknown) => {
        console.warn("[labelClassifier] Remaining spend path check failed", error instanceof Error ? error.name : "unknown");
        return false;
      }))(),
      (async () => teamPlanAllowanceEnabled(teamId))(),
    ]);
    if (holdsResult.status === "rejected") throw holdsResult.reason;
    const gatewayFundingSource = gatewayFundingSourceForApiKey(gatewayKey);
    if (allowanceResult.status === "rejected") throw allowanceResult.reason;
    if (!batchEligibleFunding(gatewayFundingSource, allowanceResult.value, holdsResult.value)) return false;
    if (!(await fundedBatchAllowed({ gatewayApiKey: gatewayKey, fundingSource: gatewayFundingSource, teamId, userId }))) return false;
    const model = gatewayCatalogModelSlug("anthropic/claude-haiku-5.5");
    if (!batchEligibleModel(model)) return false;
    await submitSmartLabelBatch({
      label,
      model,
      gatewayKey,
      teamId,
      usageUserId: userId,
      tasks: tasks.flatMap((task) =>
        task.updatedAt
          ? [{
              id: task.id,
              projectId: task.projectId,
              title: task.title,
              description: convertHtmlToText(task.description_?.content || task.description || ""),
              updatedAt: task.updatedAt,
              classificationSnapshot: task.classificationSnapshot,
            }]
          : [],
      ),
    });
    return true;
  } catch (error) {
    console.error("[labelClassifier] Batch submit failed; running the backfill now instead", error);
    return false;
  }
}

export async function backfillAiLabel(labelId: string, userId?: UserId) {
  const label = await prisma.label.findUnique({
    where: { id: labelId },
    select: { id: true, projectId: true, ai_prompt: true },
  });
  const prompt = label?.ai_prompt?.trim();
  if (!label?.projectId || !prompt) return;

  const candidates = await prisma.task.findMany({
    relationLoadStrategy: "join",
    where: { projectId: label.projectId, status: "Normal" },
    take: BACKFILL_LIMIT,
    orderBy: { id: "asc" },
    select: {
      id: true,
      title: true,
      description: true,
      userId: true,
      agentId: true,
      projectId: true,
      updatedAt: true,
      description_: { select: { content: true } },
      project: { select: { teamId: true } },
    },
  }) as ClassifiableTask[];
  const definition = { labelId: label.id, prompt };
  let tasks: Array<ClassifiableTask & { classificationSnapshot?: ClassificationSnapshot }> = candidates;
  if (candidates.length) {
    const taskIds = candidates.map(({ id }) => id);
    const [records, assignments] = await Promise.all([
      prisma.aiLabelClassification.findMany({
        where: { labelId, taskId: { in: taskIds } },
        select: { taskId: true, inputHash: true, matches: true },
      }),
      prisma.taskLabel.findMany({ where: { labelId, taskId: { in: taskIds } }, select: { taskId: true } }),
    ]);
    const previous = new Map(records.map((record) => [record.taskId, record]));
    const assigned = new Set(assignments.map(({ taskId }) => taskId));
    tasks = candidates.flatMap((task) => {
      const inputHash = labelClassificationInputHash({ title: task.title, description: convertHtmlToText(task.description_?.content || task.description || "") }, definition);
      const isAssigned = assigned.has(task.id);
      const record = previous.get(task.id);
      return record?.inputHash === inputHash && record.matches === isAssigned
        ? []
        : [{ ...task, classificationSnapshot: { inputHash, assigned: isAssigned } }];
    });
  }
  if (tasks.some((task) => task.agentId)) {
    tasks = tasks.filter((task) => !task.agentId);
  }
  if (tasks.length === 0) return;
  if (await trySmartLabelBatch(userId, { id: label.id, prompt }, tasks)) return;
  const actor = await getAiActor();
  const definitions = [{ labelId: label.id, prompt }];
  let nextTaskIndex = 0;
  const worker = async () => {
    while (nextTaskIndex < tasks.length) {
      const task = tasks[nextTaskIndex++];
      try {
        if (!task.updatedAt) continue;
        await classifyTaskWithDefinitions({
          task,
          definitions,
          actor,
          snapshotAt: task.updatedAt,
          classificationSnapshot: task.classificationSnapshot,
        });
      } catch (error) {
        console.error(`Smart label backfill failed for task ${task.id}`, error);
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(BACKFILL_CONCURRENCY, tasks.length) },
      worker
    )
  );
}
