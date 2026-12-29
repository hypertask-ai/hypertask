import type { Prisma } from "@prisma/client";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import prisma from "@/lib/prisma";
import {
  isBlockingRelationType,
  wouldCreateBlockingCycle,
} from "@/lib/tasks/blockingRelationCycle";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export const taskRelationTypes = [
  "RelatedTo",
  "BlockedBy",
  "BlockedTo",
  "Duplicate",
] as const;

export type TaskRelationType = (typeof taskRelationTypes)[number];

export const isTaskRelationType = (
  relationType: unknown
): relationType is TaskRelationType =>
  typeof relationType === "string" &&
  taskRelationTypes.includes(relationType as TaskRelationType);

const MAX_DATABASE_INT = 2_147_483_647;

const isDatabaseInt = (value: number) => Math.abs(value) <= MAX_DATABASE_INT;

const pairKey = (first: number, second: number) => `${first}:${second}`;

const targetKey = (related: any) =>
  pairKey(parseInt(related.projectId), parseInt(related.uniqueIndex));

export const addRelatedTasks = async (relations: any, userId: number, agentId?: string | null, teamScope?: AgentTokenTeamScope | null) => {
  try {
    console.log("🚀 ~ addRelatedTasks ~ relations:", relations);
    const relatedTasks = relations.relatedTasks;
    const invalidRelationType = relatedTasks?.some(
      (related: any) =>
        related.relationType !== undefined &&
        !isTaskRelationType(related.relationType)
    );
    if (invalidRelationType) {
      return {
        status: 400,
        json: { message: "Invalid relation type" },
      };
    }
    const projectWhere: Prisma.ProjectWhereInput = {
      status: "Normal",
      ...(teamScope == null ? getProjectWhere(userId) : getProjectWhere(userId, agentId, teamScope)),
    };
    const currentTaskId = parseInt(relations.currentTaskId);
    const targetPairs = new Map<string, { projectId: number; uniqueIndex: number }>();
    for (const related of relatedTasks ?? []) {
      const projectId = parseInt(related.projectId);
      const uniqueIndex = parseInt(related.uniqueIndex);
      if (!isDatabaseInt(projectId) || !isDatabaseInt(uniqueIndex)) continue;
      targetPairs.set(pairKey(projectId, uniqueIndex), { projectId, uniqueIndex });
    }
    const uniqueTargets = [...targetPairs.values()];

    const loadTargetTasks = async () =>
      uniqueTargets.length > 0
        ? prisma.task.findMany({
            where: {
              OR: uniqueTargets,
              project: projectWhere,
            },
            select: {
              id: true,
              title: true,
              projectId: true,
              uniqueIndex: true,
            },
          })
        : [];
    const [currentTaskResult, targetTasksResult] = await Promise.allSettled([
      prisma.task.findFirst({
        where: {
          id: currentTaskId,
          project: projectWhere,
        },
        select: {
          id: true,
          parentTaskId: true,
          subTasks: {
            select: {
              id: true,
            },
          },
        },
        relationLoadStrategy: "join",
      }),
      loadTargetTasks(),
    ]);

    if (currentTaskResult.status === "rejected") throw currentTaskResult.reason;
    const currentTask = currentTaskResult.value;
    if (!currentTask)
      return {
        status: 403,
        json: { message: "Forbidden" },
      };
    if (targetTasksResult.status === "rejected") throw targetTasksResult.reason;

    const unlinkableIds = new Set([
      currentTask.id,
      currentTask.parentTaskId,
      ...currentTask.subTasks.map(({ id }) => id),
    ]);
    const linkableTasks = targetTasksResult.value.filter(({ id }) => !unlinkableIds.has(id));
    const targetTasksByKey = new Map(
      linkableTasks.map((task) => [pairKey(task.projectId, task.uniqueIndex), task] as const)
    );
    const targetIds = [...new Set(linkableTasks.map(({ id }) => id))];
    const relationAdded = [];
    if (targetIds.length > 0) {
      const existingRelations = await prisma.taskRelations.findMany({
        where: {
          OR: [
            { sourceTaskId: currentTask.id, targetTaskId: { in: targetIds } },
            { sourceTaskId: { in: targetIds }, targetTaskId: currentTask.id },
          ],
        },
        select: {
          id: true,
          sourceTaskId: true,
          targetTaskId: true,
          relationType: true,
        },
      });
      const existingByPair = new Map(
        existingRelations.map((relation) => [pairKey(relation.sourceTaskId, relation.targetTaskId), relation] as const)
      );

      for (const related of relatedTasks) {
        const target = targetTasksByKey.get(targetKey(related));
        if (!target) continue;

        const relationType: TaskRelationType = related.relationType ?? "RelatedTo";
        const nextRelation = {
          sourceTaskId: currentTask.id,
          targetTaskId: target.id,
          relationType,
        };
        if (
          isBlockingRelationType(relationType) &&
          (await wouldCreateBlockingCycle(prisma, nextRelation))
        ) {
          return {
            status: 400,
            json: { message: "Blocking relation would create a dependency cycle" },
          };
        }

        const forwardKey = pairKey(currentTask.id, target.id);
        const existingRelation =
          existingByPair.get(forwardKey) ??
          existingByPair.get(pairKey(target.id, currentTask.id));
        if (
          existingRelation?.sourceTaskId === currentTask.id &&
          existingRelation.relationType === relationType
        ) {
          continue;
        }

        const relation = existingRelation
          ? await prisma.taskRelations.update({
              where: { id: existingRelation.id },
              data: nextRelation,
              include: { targetTask: true },
              relationLoadStrategy: "join",
            })
          : await prisma.taskRelations.create({
              data: nextRelation,
              include: { targetTask: true },
              relationLoadStrategy: "join",
            });
        existingByPair.delete(pairKey(target.id, currentTask.id));
        existingByPair.set(forwardKey, { id: relation.id, ...nextRelation });
        relationAdded.push(relation);
      }
    }
    return {
      status: 200,
      json: relationAdded,
    };
  } catch (error) {
    console.log("🚀 ~ addRelatedTasks ~ error:", error);
    return {
      status: 500,
      json: [],
    };
  }
};
