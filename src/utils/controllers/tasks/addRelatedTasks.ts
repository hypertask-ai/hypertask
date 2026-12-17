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

    const currentTask = await prisma.task.findFirst({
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
    });

    if (!currentTask)
      return {
        status: 403,
        json: { message: "Forbidden" },
      };
    const relationAdded = [];
    if (relatedTasks && relatedTasks.length > 0) {
      for (const related of relatedTasks) {
        const relatedProjectId = parseInt(related.projectId);
        if (!accessibleProjectIdSet.has(relatedProjectId)) continue;

        const taskToFind = await prisma.task.findFirst({
          where: {
            uniqueIndex: parseInt(related.uniqueIndex),
            projectId: relatedProjectId,
            ...(teamScope == null ? {} : { project: getProjectWhere(userId, agentId, teamScope) }),
          },
          select: {
            id: true,
            title: true,
          },
        });
        console.log("🚀 ~ addRelatedTasks ~ taskToFind:", taskToFind);

        if (taskToFind) {
          if (
            currentTask.parentTaskId !== taskToFind.id &&
            currentTask.subTasks.every(
              (subtask) => subtask.id !== taskToFind.id
            )
          ) {
            const relationType: TaskRelationType =
              related.relationType ?? "RelatedTo";
            const existingRelation = await prisma.taskRelations.findFirst({
              where: {
                OR: [
                  {
                    sourceTaskId: currentTask.id,
                    targetTaskId: taskToFind.id,
                  },
                  {
                    sourceTaskId: taskToFind.id,
                    targetTaskId: currentTask.id,
                  },
                ],
              },
              include: {
                targetTask: {
                  select: {
                    title: true,
                    id: true,
                  },
                },
                sourceTask: {
                  select: {
                    title: true,
                    id: true,
                  },
                },
              },
            });
            console.log(
              "🚀 ~ addRelatedTasks ~ existingRelation:",
              existingRelation
            );

            if (taskToFind.id === currentTask.id) continue;

            if (
              isBlockingRelationType(relationType) &&
              (await wouldCreateBlockingCycle(prisma, {
                sourceTaskId: currentTask.id,
                targetTaskId: taskToFind.id,
                relationType,
              }))
            ) {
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
              });

              relationAdded.push(relation);
            }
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
