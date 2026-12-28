import type { Project } from "@prisma/client";

type TaskRelations = {
  projectId: Project["id"];
  parentTask?: {
    projectId: Project["id"];
    subTasks?: { projectId: Project["id"] }[];
  } | null;
  subTasks?: { projectId: Project["id"] }[];
};

export function stripForeignTaskRelations<T extends TaskRelations>(task: T): T {
  return {
    ...task,
    ...(task.parentTask !== undefined ? {
      parentTask: task.parentTask?.projectId === task.projectId
        ? {
            ...task.parentTask,
            ...(task.parentTask.subTasks ? {
              subTasks: task.parentTask.subTasks.filter((subTask) => subTask.projectId === task.projectId),
            } : {}),
          }
        : null,
    } : {}),
    ...(task.subTasks ? {
      subTasks: task.subTasks.filter((subTask) => subTask.projectId === task.projectId),
    } : {}),
  };
}
