import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import type { IProject, ITask, IView } from "@/models/model";

export const BOARD_SYNC_CONTRACT_VERSION = 1 as const;
export const BOARD_READ_MODEL_SCHEMA_VERSION = 1 as const;

export type BoardSyncPayloadV1 = {
  project: IProject;
  tasks: ITask[];
  allViews: IView[];
};

export type BoardReadModelSnapshotV1 = {
  key: string;
  contractVersion: typeof BOARD_SYNC_CONTRACT_VERSION;
  schemaVersion: typeof BOARD_READ_MODEL_SCHEMA_VERSION;
  accountId: UserId | number;
  projectId: ProjectId | number;
  savedAt: string;
  project: IProject;
  taskOrder: (TaskId | number)[];
  tasksById: Record<string, ITask>;
  allViews: IView[];
};

export const boardReadModelKey = (accountId: UserId | number, projectId: ProjectId | number) =>
  `${BOARD_READ_MODEL_SCHEMA_VERSION}:${accountId}:${projectId}`;

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

export const isBoardReadModelSnapshotV1 = (
  value: unknown,
  expectedAccountId?: UserId | number,
  expectedProjectId?: ProjectId | number,
): value is BoardReadModelSnapshotV1 => {
  if (!value || Array.isArray(value) || typeof value !== "object") return false;
  const snapshot = value as Partial<BoardReadModelSnapshotV1>;
  if (
    snapshot.contractVersion !== BOARD_SYNC_CONTRACT_VERSION ||
    snapshot.schemaVersion !== BOARD_READ_MODEL_SCHEMA_VERSION ||
    !isPositiveInteger(snapshot.accountId) ||
    !isPositiveInteger(snapshot.projectId) ||
    snapshot.key !== boardReadModelKey(snapshot.accountId, snapshot.projectId) ||
    snapshot.project?.id !== snapshot.projectId ||
    !Array.isArray(snapshot.taskOrder) ||
    !snapshot.tasksById ||
    Array.isArray(snapshot.tasksById) ||
    typeof snapshot.tasksById !== "object" ||
    !Array.isArray(snapshot.allViews) ||
    typeof snapshot.savedAt !== "string"
  ) {
    return false;
  }
  if (expectedAccountId != null && snapshot.accountId !== expectedAccountId) {
    return false;
  }
  if (expectedProjectId != null && snapshot.projectId !== expectedProjectId) {
    return false;
  }
  return snapshot.taskOrder.every((taskId) => {
    const task = snapshot.tasksById?.[String(taskId)];
    return (
      isPositiveInteger(taskId) &&
      task?.id === taskId &&
      task.projectId === snapshot.projectId
    );
  });
};

export const createBoardReadModelSnapshot = ({
  accountId,
  projectId,
  payload,
  savedAt = new Date().toISOString(),
}: {
  accountId: UserId | number;
  projectId: ProjectId | number;
  payload: BoardSyncPayloadV1;
  savedAt?: string;
}): BoardReadModelSnapshotV1 | null => {
  if (
    !isPositiveInteger(accountId) ||
    !isPositiveInteger(projectId) ||
    payload.project?.id !== projectId
  ) {
    return null;
  }

  const tasksById: Record<string, ITask> = {};
  const taskOrder: (TaskId | number)[] = [];
  for (const task of payload.tasks) {
    if (
      !isPositiveInteger(task?.id) ||
      task.projectId !== projectId
    ) {
      continue;
    }
    const taskKey = String(task.id);
    if (!(taskKey in tasksById)) taskOrder.push(task.id);
    tasksById[taskKey] = task;
  }

  const {
    tasks: _tasks,
    sections: _sections,
    filteredSections: _filteredSections,
    firstTask: _firstTask,
    ...project
  } = payload.project;

  return {
    key: boardReadModelKey(accountId, projectId),
    contractVersion: BOARD_SYNC_CONTRACT_VERSION,
    schemaVersion: BOARD_READ_MODEL_SCHEMA_VERSION,
    accountId,
    projectId,
    savedAt,
    project: project as IProject,
    taskOrder,
    tasksById,
    allViews: payload.allViews,
  };
};

export type BoardReadModelRevocationV1 = {
  key: string;
  accountId: UserId | number;
  projectId: ProjectId | number;
  revokedAt: string;
};

export const createBoardReadModelRevocation = (
  accountId: UserId | number,
  projectId: ProjectId | number,
  revokedAt: string = new Date().toISOString(),
): BoardReadModelRevocationV1 => ({
  key: boardReadModelKey(accountId, projectId),
  accountId,
  projectId,
  revokedAt,
});

export const isBoardReadModelRevocationV1 = (
  value: unknown,
  expectedAccountId?: UserId | number,
  expectedProjectId?: ProjectId | number,
): value is BoardReadModelRevocationV1 => {
  if (!value || Array.isArray(value) || typeof value !== "object") return false;
  const revocation = value as Partial<BoardReadModelRevocationV1>;
  return (
    isPositiveInteger(revocation.accountId) &&
    isPositiveInteger(revocation.projectId) &&
    revocation.key ===
      boardReadModelKey(revocation.accountId, revocation.projectId) &&
    typeof revocation.revokedAt === "string" &&
    (expectedAccountId == null || revocation.accountId === expectedAccountId) &&
    (expectedProjectId == null || revocation.projectId === expectedProjectId)
  );
};

export const materializeBoardReadModelSnapshot = (
  snapshot: BoardReadModelSnapshotV1,
): BoardSyncPayloadV1 => ({
  project: snapshot.project,
  tasks: snapshot.taskOrder.map((taskId) => snapshot.tasksById[String(taskId)]),
  allViews: snapshot.allViews,
});
