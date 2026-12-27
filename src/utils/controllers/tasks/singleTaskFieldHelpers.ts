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

const EDITABLE_TASK_FIELDS = [
  "title",
  "description",
  "section",
  "sectionId",
  "ranking",
  "status",
  "parentTaskId",
  "cycleId",
  "dueDate",
  "dueDateNotifiedAt",
  "startDate",
  "recurrence",
  "acceptanceCriteria",
] as const satisfies readonly (keyof Task)[];

const BOARD_MOVE_IDENTITY_FIELDS = [
  "projectId",
  "uniqueIndex",
  "ticketNumber",
] as const satisfies readonly (keyof Task)[];

type TaskWritePermissions = Pick<UpdateTaskSingleOptions, "allowProjectChange" | "allowTrash">;

export function editableTaskMutation(
  requestedMutation: Record<string, unknown>,
  permissions: TaskWritePermissions = {},
): Record<string, unknown> {
  const writableFields = permissions.allowProjectChange
    ? [...EDITABLE_TASK_FIELDS, ...BOARD_MOVE_IDENTITY_FIELDS]
    : EDITABLE_TASK_FIELDS;
  const mutation: Record<string, unknown> = {};
  for (const field of writableFields) {
    const requested = requestedMutation[field];
    if (requested === undefined) continue;
    if (field === "status" && requested === "Deleted" && !permissions.allowTrash) continue;
    mutation[field] = requested;
  }
  return mutation;
}

export function taskMutationRefusal(
  currentTask: Pick<Task, "projectId" | "status">,
  requestedMutation: Record<string, unknown>,
  permissions: TaskWritePermissions,
): string | null {
  if (hasNestedTaskWrites(requestedMutation)) return "Nested writes are not allowed";
  if (
    requestedMutation.projectId !== undefined &&
    requestedMutation.projectId !== currentTask.projectId &&
    !permissions.allowProjectChange
  ) {
    return "Use the cross-board move endpoint to change project";
  }
  if (
    requestedMutation.status === "Deleted" &&
    currentTask.status !== "Deleted" &&
    !permissions.allowTrash
  ) {
    return "Use the delete endpoint to move a task to Trash";
  }
  return null;
}

export function taskUpdateData(
  currentState: Task,
  requestedMutation: Record<string, unknown>,
  permissions: TaskWritePermissions = {},
) {
  const editableMutation = editableTaskMutation(requestedMutation, permissions);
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
    ...editableMutation,
  };
  Object.assign(updateData, taskLifecycleTimestampChanges(editableMutation.status, new Date()));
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
