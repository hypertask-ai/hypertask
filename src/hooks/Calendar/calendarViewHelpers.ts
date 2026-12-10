import type { CalendarTaskFilterSets } from "./calendarTaskFilters";
import type { ITask } from "@/models/model";
import { DEFAULT_CALENDAR_SETTINGS, DEFAULT_CALENDAR_TASK_FILTERS, type CalendarDisplay, type CalendarSavedView, type CalendarSettings, type CalendarTaskFilters } from "@/models/Calendar/model";
import { isTaskAssignedToMe } from "@/utils/helperFunctions/calendar.functions";

export const normalizedTaskFilters = (
  filters: CalendarTaskFilters,
): CalendarTaskFilters => ({
  assignedToMe: filters.assignedToMe,
  updatedBy: [...filters.updatedBy].sort((a, b) => a - b), createdBy: [...filters.createdBy].sort((a, b) => a - b),
  priority: [...filters.priority].sort((a, b) => a - b), assignees: [...filters.assignees].sort((a, b) => a - b),
  assigneeAgents: [...filters.assigneeAgents].sort(), updatedByAgents: [...filters.updatedByAgents].sort(),
  labels: [...filters.labels].sort(), size: [...filters.size].sort((a, b) => a - b),
  matchFilters: filters.matchFilters,
});
export type CalendarViewState = Pick<
  CalendarSavedView,
  "checkedProjects" | "taskFilters" | "settings" | "sort"
>;
export const calendarSettingsPatch = (
  settings: CalendarViewState["settings"],
): Pick<CalendarSettings, "weekStartsOn" | "showWeekends"> => ({
  weekStartsOn: settings.weekStartsOn,
  showWeekends: settings.showWeekends,
});
export const canonicalCalendarViewState = (
  state: CalendarViewState,
): CalendarViewState => ({
  checkedProjects: [...new Set(state.checkedProjects)].sort((a, b) => a - b),
  taskFilters: normalizedTaskFilters(state.taskFilters),
  settings: { ...calendarSettingsPatch(state.settings), view: state.settings.view },
  sort: state.sort ? { mode: state.sort.mode, order: state.sort.order } : null,
});
export const DEFAULT_CALENDAR_VIEW_STATE: CalendarViewState = {
  checkedProjects: [], taskFilters: DEFAULT_CALENDAR_TASK_FILTERS,
  settings: { ...DEFAULT_CALENDAR_SETTINGS, view: "week" }, sort: null,
};
export const isSameCalendarViewState = (left: CalendarViewState, right: CalendarViewState): boolean =>
  JSON.stringify(canonicalCalendarViewState(left)) === JSON.stringify(canonicalCalendarViewState(right));

export const checkedProjectIds = (checkedProjects: Record<number, boolean>): number[] =>
  Object.entries(checkedProjects).filter(([, checked]) => checked).map(([projectId]) => Number(projectId));
export const checkedProjectsRecord = (projectIds: number[]): Record<number, boolean> =>
  Object.fromEntries(projectIds.map((projectId) => [projectId, true]));
export const findCalendarView = (views: CalendarSavedView[], viewId: string | null): CalendarSavedView | null =>
  views.find((view) => view.id === viewId) ?? null;
export const resolveAppliedCalendarViewId = (views: CalendarSavedView[], appliedViewId: string | null): string | null =>
  views.some((view) => view.id === appliedViewId) ? appliedViewId : null;
export const sortCalendarViews = (views: CalendarSavedView[]): CalendarSavedView[] =>
  [...views].sort((left, right) => {
    if (left.visibility !== right.visibility) return left.visibility === "Private" ? -1 : 1;
    return new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();
  });

export const parseCalendarDateParam = (value: string | null): Date | null => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  const isExactDate = parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
  return isExactDate ? parsed : null;
};
export const formatCalendarDateParam = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
export const buildCalendarUrlSearch = (search: string, view: CalendarDisplay, date: Date): string => {
  const params = new URLSearchParams(search);
  params.set("view", view);
  params.set("date", formatCalendarDateParam(date));
  return `?${params.toString()}`;
};

const isPriorityFilter = (task: ITask, priorityIndices: ReadonlySet<number>): boolean =>
  priorityIndices.size > 0 && priorityIndices.has(task.priority?.priority_index ?? 0);
const isSizeFilter = (task: ITask, sizeIndices: ReadonlySet<number>): boolean =>
  sizeIndices.size > 0 && sizeIndices.has(task.estimate?.estimate_index ?? 0);
const isAssigneesFilter = (task: ITask, assignees: ReadonlySet<number>): boolean =>
  assignees.size > 0 &&
  (task.assignees?.some((assignee) => assignee.agentId == null && assignees.has(assignee.userId)) ?? false);
const isUpdatedByFilter = (task: ITask, updatedBy: ReadonlySet<number>): boolean =>
  updatedBy.size > 0 && (task.updatedByUserIds?.some((userId) => updatedBy.has(userId)) ?? false);
const isCreatedByFilter = (task: ITask, createdBy: ReadonlySet<number>): boolean =>
  createdBy.size > 0 && createdBy.has(Number(task.userId));
const isLabelsFilter = (task: ITask, labels: ReadonlySet<string>): boolean =>
  labels.size > 0 &&
  (task.taskLabels?.some((tl) => tl.label?.id != null && labels.has(tl.label.id)) ?? false);
const isAssigneeAgentsFilter = (task: ITask, assigneeAgents: ReadonlySet<string>): boolean =>
  assigneeAgents.size > 0 &&
  (task.assignees?.some(
    (assignee) => assignee.agentId != null && assigneeAgents.has(assignee.agentId),
  ) ?? false);
const isUpdatedByAgentsFilter = (task: ITask, updatedByAgents: ReadonlySet<string>): boolean =>
  updatedByAgents.size > 0 && task.agentId != null && updatedByAgents.has(task.agentId);

export const taskMatchesCalendarFilters = (
  task: ITask,
  filters: CalendarTaskFilters,
  filterSets: CalendarTaskFilterSets,
  accountId: number,
): boolean => {
  const activeChecks: boolean[] = [];
  if (filters.priority.length > 0) activeChecks.push(isPriorityFilter(task, filterSets.priority));
  if (filters.size.length > 0) activeChecks.push(isSizeFilter(task, filterSets.size));
  if (filters.assignedToMe) activeChecks.push(isTaskAssignedToMe(task, accountId));
  if (filters.assignees.length > 0) activeChecks.push(isAssigneesFilter(task, filterSets.assignees));
  if (filters.assigneeAgents.length > 0) activeChecks.push(isAssigneeAgentsFilter(task, filterSets.assigneeAgents));
  if (filters.updatedBy.length > 0) activeChecks.push(isUpdatedByFilter(task, filterSets.updatedBy));
  if (filters.createdBy.length > 0) activeChecks.push(isCreatedByFilter(task, filterSets.createdBy));
  if (filters.updatedByAgents.length > 0) activeChecks.push(isUpdatedByAgentsFilter(task, filterSets.updatedByAgents));
  if (filters.labels.length > 0) activeChecks.push(isLabelsFilter(task, filterSets.labels));

  if (activeChecks.length === 0) return true;
  return filters.matchFilters === "ALL" ? activeChecks.every(Boolean) : activeChecks.some(Boolean);
};
