import type { ITask } from "@/models/model";
import type { TBoardSubtaskSetting } from "@/models/Views/model";

export const SINGLE_LINE_TASK_CARD_HEIGHT = 76;

export const estimatedTaskCardHeight = (task?: ITask, subtaskSetting?: TBoardSubtaskSetting) => {
  if (!task) return SINGLE_LINE_TASK_CARD_HEIGHT;
  const hasMetadata = Boolean(
    task.dueDate ||
      task.estimate ||
      task.priority ||
      task.taskLabels?.length ||
      task.assignees?.length,
  );
  const subtaskRows = subtaskSetting === "None" ? 0 : Math.min(task.subTasks?.length ?? 0, 3);
  return SINGLE_LINE_TASK_CARD_HEIGHT + (hasMetadata ? 28 : 0) + subtaskRows * 24;
};
