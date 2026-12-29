import type { ProjectId, TaskId, UserId } from "@/lib/ids";

export const BOARD_EVENT = "board:changed";
export const TASK_EVENT = "task:changed";
export const COMMENT_EVENT = "comment:changed";
export const INBOX_EVENT = "inbox:changed";
export const AGENT_CHAT_EVENT = "agent-chat:changed";
export const TIME_EVENT = "time:changed";
export const FEATURE_FLAGS_EVENT = "feature-flags:changed";
export const MAX_BATCH_CHANNELS = 50;

export const boardChannel = (projectId: ProjectId) => `private-project-${projectId}`;
export const taskChannel = (taskId: TaskId) => `private-task-${taskId}`;
export const userChannel = (userId: UserId) => `private-user-${userId}`;
export const featureFlagsChannel = () => "private-feature-flags";
export const timeTaskChannel = (taskId: TaskId) => `private-time-task-${taskId}`;
export const timeBoardChannel = (projectId: ProjectId) =>
  `private-time-project-${projectId}`;
