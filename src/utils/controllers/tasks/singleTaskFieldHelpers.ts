import type { Prisma, Task } from "@prisma/client";
import type { AgentWebhookTaskChanges } from "@/lib/agentWebhooks/events";
import type { ITaskUpdateDescriptionActivity } from "@/models/ActivityModels";
import type { IUserActor } from "@/models/model";
import { taskLifecycleTimestampChanges } from "@/lib/mcp/tasks/humanMutationOverride";
import type { UpdateTaskSingleOptions } from "./singleTaskHelpers";

export const taskInclude = {
  description_: true,
  user: true,
  project: { select: { team: { select: { id: true, title: true } } } },
} satisfies Prisma.TaskInclude;

export const singleTaskReadInclude = {
  taskLabels: { select: { label: true, labelId: true, id: true, taskId: true } },
  estimate: true,
  priority: true,
  description_: { select: { content: true } },
  subTasks: {
    where: { status: { not: "Deleted" } },
    orderBy: { createdAt: "asc" },
  },
  parentTask: {
    include: {
      subTasks: { where: { status: { not: "Deleted" } } },
    },
  },
} satisfies Prisma.TaskInclude;

export function hasNestedTaskWrites(normalizedTask: Record<string, unknown>) {
  const nestedWriteKeys = [
    "connect", "connectOrCreate", "create", "createMany", "set",
    "disconnect", "delete", "deleteMany", "update", "updateMany", "upsert",
  ];
  return Object.values(normalizedTask).some((value) =>
    value !== null && typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    nestedWriteKeys.some((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

export function taskUpdateData(currentState: Task, requestedMutation: Record<string, unknown>) {
  const updateData: any = {
    title: currentState.title,
    description: currentState.description,
    section: currentState.section,
    sectionId: currentState.sectionId,
    userId: currentState.userId,
    status: currentState.status,
    ranking: currentState.ranking,
    archivedAt: currentState.archivedAt,
    deletedAt: currentState.deletedAt,
    updatedAt: currentState.updatedAt,
    parentTaskId: currentState.parentTaskId,
    uniqueIndex: currentState.uniqueIndex,
    projectId: currentState.projectId,
    dueDate: currentState.dueDate,
  };
  for (const key in requestedMutation) {
    if (requestedMutation[key] !== undefined) {
      updateData[key] = requestedMutation[key];
    }
  }
  Object.assign(updateData, taskLifecycleTimestampChanges(requestedMutation.status, new Date()));
  return updateData;
}

export function taskFieldChanges(currentState: Task, updatedTask: Task, sections: { id: number; section_title: string }[]) {
  const changes: Record<string, unknown> = {};
  if (currentState.sectionId !== updatedTask.sectionId) {
    const toRef = (id: number | null) => {
      const found = sections.find((section) => section.id === id);
      return found ? { id: found.id, title: found.section_title } : null;
    };
    changes.section = {
      from: toRef(currentState.sectionId),
      to: toRef(updatedTask.sectionId),
    };
  }
  if (currentState.status !== updatedTask.status) {
    changes.status = {
      from: currentState.status,
      to: updatedTask.status,
    };
  }
  const dueFrom = currentState.dueDate?.toISOString() ?? null;
  const dueTo = updatedTask.dueDate?.toISOString() ?? null;
  if (dueFrom !== dueTo) {
    changes.dueDate = { from: dueFrom, to: dueTo };
  }
  const agentChanges: AgentWebhookTaskChanges = {};
  if (changes.section) {
    agentChanges.section = changes.section as AgentWebhookTaskChanges["section"];
  }
  if (changes.status) {
    agentChanges.status = changes.status as AgentWebhookTaskChanges["status"];
  }
  return { changes, agentChanges };
}

export function descriptionActivityBody(currentUser: IUserActor, fullUser: { photoURL: string | null } | null, actingAgent: ITaskUpdateDescriptionActivity["data"]["fromAgent"]) {
  const userForActivity = fullUser
    ? { ...currentUser, photoURL: fullUser.photoURL ?? undefined }
    : currentUser;
  const activityBody: ITaskUpdateDescriptionActivity = {
    type: "TaskDescriptionUpdate",
    data: {
      fromUserId: currentUser.id,
      fromUserDisplayName: currentUser.displayName ?? "",
      fromUser: userForActivity,
      fromAgent: actingAgent ?? null,
    },
  };
  return activityBody;
}

export function taskUpdateWhere(taskId: number, options: UpdateTaskSingleOptions) {
  return {
    id: taskId,
    ...(options.expectedStatus !== undefined ? { status: options.expectedStatus } : {}),
    ...(options.expectedSectionId !== undefined ? {
      projectId: options.expectedProjectId,
      sectionId: options.expectedSectionId,
      ...(options.expectedUpdatedAt !== undefined ? { updatedAt: options.expectedUpdatedAt } : {}),
      ...(options.expectedAssigneeAgentId !== undefined ? { assignees: { some: { agentId: options.expectedAssigneeAgentId } } } : {}),
    } : {}),
  };
}

export function taskSummaryOptions(taskId: number, agentId: string | null | undefined, ownerUserId: Task["userId"], requestedMutation: Record<string, unknown>, titleChanged: boolean, descriptionChanged: boolean) {
  return {
    taskId,
    agentId: agentId ?? null,
    ownerUserId,
    activityOnlyOwnerId:
      !titleChanged &&
      !descriptionChanged &&
      requestedMutation.ticketNumber === undefined &&
      requestedMutation.projectId === undefined
        ? ownerUserId
        : null,
  };
}
