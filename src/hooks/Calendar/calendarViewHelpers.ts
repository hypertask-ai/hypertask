import { DEFAULT_CALENDAR_SETTINGS, DEFAULT_CALENDAR_TASK_FILTERS } from "@/models/Calendar/model";
import type { ITask } from "@/models/model";
import type { CalendarSavedView, CalendarTaskFilters } from "@/models/Calendar/model";
import type { CalendarTaskFilterSets } from "./calendarTaskFilters";
import { isTaskAssignedToMe } from "@/utils/helperFunctions/calendar.functions";

const normalizedTaskFilters = (
  filters: CalendarTaskFilters,
): CalendarTaskFilters => ({
  assignedToMe: filters.assignedToMe,
  updatedBy: [...filters.updatedBy].sort((a, b) => a - b),
  createdBy: [...filters.createdBy].sort((a, b) => a - b),
  priority: [...filters.priority].sort((a, b) => a - b),
  assignees: [...filters.assignees].sort((a, b) => a - b),
  assigneeAgents: [...filters.assigneeAgents].sort(),
  updatedByAgents: [...filters.updatedByAgents].sort(),
  labels: [...filters.labels].sort(),
  size: [...filters.size].sort((a, b) => a - b),
  matchFilters: filters.matchFilters,
});

export type CalendarViewState = Pick<
  CalendarSavedView,
  "checkedProjects" | "taskFilters" | "settings" | "sort"
>;

export const canonicalCalendarViewState = (
  state: CalendarViewState,
): CalendarViewState => ({
  checkedProjects: [...new Set(state.checkedProjects)].sort((a, b) => a - b),
  taskFilters: normalizedTaskFilters(state.taskFilters),
  settings: {
    weekStartsOn: state.settings.weekStartsOn,
    showWeekends: state.settings.showWeekends,
    view: state.settings.view,
  },
  sort: state.sort
    ? { mode: state.sort.mode, order: state.sort.order }
    : null,
});

const isPriorityFilter = (task: ITask, priorityIndices: ReadonlySet<number>): boolean => {
  if (priorityIndices.size === 0) return false;
  return priorityIndices.has(task.priority?.priority_index ?? 0);
};

const isSizeFilter = (task: ITask, sizeIndices: ReadonlySet<number>): boolean => {
  if (sizeIndices.size === 0) return false;
  return sizeIndices.has(task.estimate?.estimate_index ?? 0);
};

const isAssignedToMeFilter = (task: ITask, assignedToMe: boolean, accountId: number): boolean => {
  if (!assignedToMe) return false;
  return isTaskAssignedToMe(task, accountId);
};

const isAssigneesFilter = (task: ITask, assignees: ReadonlySet<number>): boolean => {
  if (assignees.size === 0) return false;
  return task.assignees?.some((assignee) =>
    (assignee.agentId == null) && assignees.has(assignee.userId)
  ) ?? false;
};

const isUpdatedByFilter = (task: ITask, updatedBy: ReadonlySet<number>): boolean => {
  if (updatedBy.size === 0) return false;
  return task.updatedByUserIds?.some((userId) => updatedBy.has(userId)) ?? false;
};

const isCreatedByFilter = (task: ITask, createdBy: ReadonlySet<number>): boolean => {
  if (createdBy.size === 0) return false;
  return createdBy.has(Number(task.userId));
};

const isLabelsFilter = (task: ITask, labels: ReadonlySet<string>): boolean => {
  if (labels.size === 0) return false;
  return task.taskLabels?.some((tl) => tl.label?.id != null && labels.has(tl.label.id)) ?? false;
};

const isAssigneeAgentsFilter = (task: ITask, assigneeAgents: ReadonlySet<string>): boolean => {
  if (assigneeAgents.size === 0) return false;
  return task.assignees?.some((assignee) =>
    assignee.agentId != null && assigneeAgents.has(assignee.agentId)
  ) ?? false;
};

const isUpdatedByAgentsFilter = (task: ITask, updatedByAgents: ReadonlySet<string>): boolean => {
  if (updatedByAgents.size === 0) return false;
  return task.agentId != null && updatedByAgents.has(task.agentId);
};

export const taskMatchesFilters = (task: ITask, filters: CalendarTaskFilters, filterSets: CalendarTaskFilterSets, accountId: number): boolean => {
  const activeChecks: boolean[] = [];
  if (filters.priority.length > 0) {
    activeChecks.push(isPriorityFilter(task, filterSets.priority));
  }
  if (filters.size.length > 0) {
    activeChecks.push(isSizeFilter(task, filterSets.size));
  }
  if (filters.assignedToMe) {
    activeChecks.push(isAssignedToMeFilter(task, filters.assignedToMe, accountId));
  }
  if (filters.assignees.length > 0) {
    activeChecks.push(isAssigneesFilter(task, filterSets.assignees));
  }
  if (filters.assigneeAgents.length > 0) {
    activeChecks.push(isAssigneeAgentsFilter(task, filterSets.assigneeAgents));
  }
  if (filters.updatedBy.length > 0) {
    activeChecks.push(isUpdatedByFilter(task, filterSets.updatedBy));
  }
  if (filters.createdBy.length > 0) {
    activeChecks.push(isCreatedByFilter(task, filterSets.createdBy));
  }
  if (filters.updatedByAgents.length > 0) {
    activeChecks.push(isUpdatedByAgentsFilter(task, filterSets.updatedByAgents));
  }
  if (filters.labels.length > 0) {
    activeChecks.push(isLabelsFilter(task, filterSets.labels));
  }

  if (activeChecks.length === 0) return true;
  if (filters.matchFilters === "ALL") return activeChecks.every(Boolean);
  return activeChecks.some(Boolean);
};

export const DEFAULT_CALENDAR_VIEW_STATE: CalendarViewState = {
  checkedProjects: [],
  taskFilters: DEFAULT_CALENDAR_TASK_FILTERS,
  settings: { ...DEFAULT_CALENDAR_SETTINGS, view: "week" },
  sort: null,
};

export const parseCalendarDate = (date: string | null): Date | null => {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [year, month, day] = date.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() === year &&
    parsed.getMonth() === month - 1 &&
    parsed.getDate() === day
  ) {
    return parsed;
  }
  return null;
};

export const formatCalendarDate = (date: Date): string => {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
