import type { ITask } from "@/models/model";
import type { TBoardSubtaskSetting } from "@/models/Views/model";
import { cardPartsView, type CardParts } from "@/lib/kanban/cardParts";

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

export type TaskCardLayout = {
  parts: CardParts;
  subtaskSetting?: TBoardSubtaskSetting;
  isMobile: boolean;
  collapseEmptyRow: boolean;
};

const CARD_ROW_GAP = 8;
const CARD_GAP = 16;
const FIRST_PAINT_COLUMN_HEIGHT = 1400;
const PHONE_FIRST_PAINT_COLUMNS = 2;
const TITLE_LINE_HEIGHT = 18;

const titleLines = (title: string, isMobile: boolean) =>
  title
    .split("\n")
    .reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / (isMobile ? 35 : 39))), 0);

export const fittedTaskCardHeight = (
  task: ITask,
  { parts, subtaskSetting, isMobile, collapseEmptyRow }: TaskCardLayout,
) => {
  const card = cardPartsView(task, undefined, parts);
  const avatars = parts.people && (task.assignees?.length ?? 0) > 0;
  const topRowContent = Boolean(
    card.ticketNumber ||
      card.notifications?.length ||
      (subtaskSetting !== "None" && card.subTaskCount > 0) ||
      (card.commentCount ?? 0) > 0 ||
      avatars,
  );
  const tagsRow = Boolean(
    card.priority ||
      card.estimate ||
      card.dueDate ||
      card.taskLabels?.length ||
      card.task.customFieldValues?.length ||
      card.blocked,
  );
  const subtaskRows = subtaskSetting === "Card" || subtaskSetting === "Flattened_Card" ? card.subTasks?.length ?? 0 : 0;
  const parentRow = (subtaskSetting === "Flattened" || subtaskSetting === "Flattened_Card") && task.parentTask;
  const topRow = !topRowContent && collapseEmptyRow ? null : avatars ? 20 : topRowContent || !isMobile ? 16 : 0;
  const rows = [
    parentRow ? 26 : null,
    topRow,
    titleLines(task.title ?? "", isMobile) * TITLE_LINE_HEIGHT,
    tagsRow ? 20 : null,
    subtaskRows ? subtaskRows * 16 : null,
  ].filter((row): row is number => row !== null);
  return (isMobile ? 20 : 18) + rows.reduce((sum, row) => sum + row, 0) + (rows.length - 1) * CARD_ROW_GAP;
};

export const firstPaintCardCount = (
  tasks: ITask[],
  columnIndex: number,
  layout: TaskCardLayout,
) => {
  if (layout.isMobile && columnIndex >= PHONE_FIRST_PAINT_COLUMNS) return 0;
  let filled = 0;
  let count = 0;
  while (count < tasks.length && filled < FIRST_PAINT_COLUMN_HEIGHT) {
    filled += fittedTaskCardHeight(tasks[count], layout) + CARD_GAP;
    count += 1;
  }
  return count;
};
