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
    const accessibleProjects = await prisma.project.findMany({
      where: {
        status: "Normal",
        ...(teamScope == null ? getProjectWhere(userId) : getProjectWhere(userId, agentId, teamScope)),
      },
      select: {
        id: true,
      },
    });
    const accessibleProjectIds = accessibleProjects.map(({ id }) => id);
    const accessibleProjectIdSet = new Set(accessibleProjectIds);

    const targetPairs: { projectId: number; uniqueIndex: number }[] =
      relatedTasks && relatedTasks.length > 0
        ? relatedTasks
            .map((related: any) => ({
              projectId: parseInt(related.projectId),
              uniqueIndex: parseInt(related.uniqueIndex),
            }))
            .filter(({ projectId }: { projectId: number }) => accessibleProjectIdSet.has(projectId))
        : [];

    const currentTaskPromise = prisma.task.findFirst({
      where: {
        id: parseInt(relations.currentTaskId),
        projectId: { in: accessibleProjectIds },
        ...(teamScope == null ? {} : { project: getProjectWhere(userId, agentId, teamScope) }),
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
    });

    const targetTasksPromise = targetPairs.length > 0
      ? prisma.task.findMany({
          where: {
            OR: targetPairs,
            ...(teamScope == null ? {} : { project: getProjectWhere(userId, agentId, teamScope) }),
          },
          select: {
            id: true,
            title: true,
            projectId: true,
            uniqueIndex: true,
          },
        })
      : Promise.resolve([]);

    const [currentTaskResult, targetTasksResult] = await Promise.allSettled([
      currentTaskPromise,
      targetTasksPromise,
    ]);
    if (currentTaskResult.status === "rejected") throw currentTaskResult.reason;
    const currentTask = currentTaskResult.value;
    if (!currentTask)
      return {
        status: 403,
        json: { message: "Forbidden" },
      };
    if (targetTasksResult.status === "rejected") throw targetTasksResult.reason;
    const relationAdded = [];
    if (relatedTasks && relatedTasks.length > 0) {
      const targetTasksByKey = new Map<string, { id: number; title: string }>();
      for (const { id, title, projectId, uniqueIndex } of targetTasksResult.value) {
        targetTasksByKey.set(`${projectId}:${uniqueIndex}`, { id, title });
      }
      const excludedIds = new Set<number>([
        currentTask.id,
        ...(currentTask.parentTaskId == null ? [] : [currentTask.parentTaskId]),
        ...currentTask.subTasks.map(({ id }) => id),
      ]);
      const candidateTargetIds = [
        ...new Set(
          [...targetTasksByKey.values()]
            .map(({ id }) => id)
            .filter((id) => !excludedIds.has(id))
        ),
      ];
      const existingByPair = new Map<
        string,
        {
          id: number;
          relationType: TaskRelationType;
          sourceTaskId: number;
          targetTaskId: number;
        }
      >();
      if (candidateTargetIds.length > 0) {
        const existingRelations = await prisma.taskRelations.findMany({
          where: {
            OR: [
              {
                sourceTaskId: currentTask.id,
                targetTaskId: { in: candidateTargetIds },
              },
              {
                sourceTaskId: { in: candidateTargetIds },
                targetTaskId: currentTask.id,
              },
            ],
          },
          select: {
            id: true,
            relationType: true,
            sourceTaskId: true,
            targetTaskId: true,
          },
        });
        for (const rel of existingRelations) {
          existingByPair.set(`${rel.sourceTaskId}:${rel.targetTaskId}`, {
            ...rel,
            relationType: rel.relationType as TaskRelationType,
          });
        }
      }
      for (const related of relatedTasks) {
        const relatedProjectId = parseInt(related.projectId);
        if (!accessibleProjectIdSet.has(relatedProjectId)) continue;

        const taskToFind = targetTasksByKey.get(
          `${relatedProjectId}:${parseInt(related.uniqueIndex)}`
        ) ?? null;
        console.log("🚀 ~ addRelatedTasks ~ taskToFind:", taskToFind);

        if (taskToFind) {
          if (excludedIds.has(taskToFind.id)) continue;
          const relationType: TaskRelationType =
            related.relationType ?? "RelatedTo";
          const forwardKey = `${currentTask.id}:${taskToFind.id}`;
          const reverseKey = `${taskToFind.id}:${currentTask.id}`;
          const existingRelation =
            existingByPair.get(forwardKey) ??
            existingByPair.get(reverseKey) ??
            null;
          const wouldCreateCycle = isBlockingRelationType(relationType)
            ? await wouldCreateBlockingCycle(prisma, {
                sourceTaskId: currentTask.id,
                targetTaskId: taskToFind.id,
                relationType,
              })
            : false;
          console.log(
            "🚀 ~ addRelatedTasks ~ existingRelation:",
            existingRelation
          );

          if (wouldCreateCycle) {
            return {
              status: 400,
              json: { message: "Blocking relation would create a dependency cycle" },
            };
          }

          if (!existingRelation) {
            const relation = await prisma.taskRelations.create({
              data: {
                sourceTaskId: currentTask.id,
                targetTaskId: taskToFind.id,
                relationType: relationType,
              },
              include: {
                targetTask: true,
              },
              relationLoadStrategy: "join",
            });

            existingByPair.set(forwardKey, {
              id: relation.id,
              sourceTaskId: currentTask.id,
              targetTaskId: taskToFind.id,
              relationType,
            });
            relationAdded.push(relation);
          } else if (
            existingRelation.relationType !== relationType ||
            existingRelation.sourceTaskId !== currentTask.id ||
            existingRelation.targetTaskId !== taskToFind.id
          ) {
            const relation = await prisma.taskRelations.update({
              where: {
                id: existingRelation.id,
              },
              data: {
                sourceTaskId: currentTask.id,
                targetTaskId: taskToFind.id,
                relationType: relationType,
              },
              include: {
                targetTask: true,
              },
              relationLoadStrategy: "join",
            });

            existingByPair.set(forwardKey, {
              id: relation.id,
              sourceTaskId: currentTask.id,
              targetTaskId: taskToFind.id,
              relationType,
            });
            relationAdded.push(relation);
          }
        }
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
