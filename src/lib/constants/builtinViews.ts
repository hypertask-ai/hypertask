import type { IProject, ISection, ITask, IView } from "@/models/model";
import type { ProjectId, SectionId, UserId } from "@/lib/ids";
import { doneColumnTitles, isDoneColumn } from "@/lib/doneColumns";
import { resolveCycleWindow } from "@/lib/cycles";

export const BUILTIN_VIEW_IDS = {
  myTasks: "builtin:my-tasks",
  overdue: "builtin:overdue",
  blocked: "builtin:blocked",
  blockedByMe: "builtin:blocked-by-me",
  agents: "builtin:agents",
  currentCycle: "builtin:current-cycle",
  nextCycle: "builtin:next-cycle",
  decisions: "builtin:decisions",
} as const;

export type BuiltinViewId =
  (typeof BUILTIN_VIEW_IDS)[keyof typeof BUILTIN_VIEW_IDS];

export interface BuiltinViewContext {
  currentUserId?: UserId | number | null;
  now?: Date | number;
  doneSectionTitles?: ReadonlySet<string>;
  currentCycleId?: number | null;
  nextCycleId?: number | null;
  cyclesEnabled?: boolean;
  currentUserNames?: string[];
  leaveFinishedOut?: boolean;
}

export interface BuiltinView {
  id: BuiltinViewId;
  title: string;
  builtin: true;
  predicate: (task: ITask, context: BuiltinViewContext) => boolean;
  sectionPredicate?: (sectionTitle: string, context: BuiltinViewContext) => boolean;
  hideEmptySections?: boolean;
  available?: (context: BuiltinViewContext) => boolean;
}

export type BoardView = IView | BuiltinView;

const isPastDate = (value: Date, now: Date | number | undefined) => {
  const timestamp = new Date(value).getTime();
  const nowTimestamp = now instanceof Date ? now.getTime() : now ?? Date.now();
  return Number.isFinite(timestamp) && timestamp < nowTimestamp;
};

export const myTasksPredicate: BuiltinView["predicate"] = (task, context) =>
  context.currentUserId != null &&
  (task.assignees ?? []).some(
    (assignee) =>
      assignee.userId === context.currentUserId &&
      (assignee.agentId === null || assignee.agentId === undefined),
  );

export const overduePredicate: BuiltinView["predicate"] = (task, context) =>
  task.status === "Normal" &&
  task.dueDate != null &&
  isPastDate(task.dueDate, context.now) &&
  !isDoneColumn(task.section, context.doneSectionTitles);

const inFinishedColumn = (task: ITask, context: BuiltinViewContext) =>
  context.leaveFinishedOut === true &&
  isDoneColumn(task.section, context.doneSectionTitles);

export const taskInColumn = <T extends { sectionId?: SectionId | number | null; section?: string | null }>(
  task: T,
  column: { sectionId?: SectionId | number | null; section_title?: string | null },
): T => ({
  ...task,
  sectionId: column.sectionId ?? task.sectionId,
  section: column.section_title ?? task.section,
});

export const BLOCKED_VIEW_RULE =
  "Waiting on a person, or blocked by another ticket. Done columns stay out.";

export const BLOCKED_BY_ME_VIEW_RULE = "Waiting on you. Done columns stay out.";

export const blockedViewRule = (viewId: string | undefined) => {
  if (viewId === BUILTIN_VIEW_IDS.blocked) return BLOCKED_VIEW_RULE;
  if (viewId === BUILTIN_VIEW_IDS.blockedByMe) return BLOCKED_BY_ME_VIEW_RULE;
  return null;
};

export const blockedPredicate: BuiltinView["predicate"] = (task, context) =>
  task.status !== "Archive" &&
  task.status !== "Deleted" &&
  (task.waitingOnUserId != null || (task.blockingTasks?.length ?? 0) > 0) &&
  !inFinishedColumn(task, context);

export const blockedByMePredicate: BuiltinView["predicate"] = (task, context) =>
  task.status !== "Archive" &&
  task.status !== "Deleted" &&
  context.currentUserId != null &&
  task.waitingOnUserId === context.currentUserId &&
  !inFinishedColumn(task, context);

export const getBlockedByMeSections = (
  project: IProject,
  context: BuiltinViewContext,
  sections: ISection[] = project.sections ?? [],
) => {
  const placements = new Map(sections.flatMap((section) =>
    (section.items ?? []).map((task) => [task.id, {
      sectionId: section.sectionId ?? section.id ?? task.sectionId,
      ranking: task.ranking,
    }] as const),
  ));
  const tasks = (project.tasks ?? []).map((task) => {
    const placement = placements.get(task.id);
    return placement ? { ...task, ...placement } : task;
  });
  return (project.section ?? []).map((section) => ({
    ...section,
    sectionId: section.id ?? section.sectionId,
    visibility: true,
    items: tasks.filter((task) =>
      task.sectionId === (section.id ?? section.sectionId) &&
      blockedByMePredicate(task, context),
    ),
  }));
};

export const agentsPredicate: BuiltinView["predicate"] = (task) =>
  (task.assignees ?? []).some((assignee) => assignee.agentId != null);

export const currentCyclePredicate: BuiltinView["predicate"] = (task, context) =>
  context.currentCycleId != null && task.cycleId === context.currentCycleId;

export const nextCyclePredicate: BuiltinView["predicate"] = (task, context) =>
  context.nextCycleId != null && task.cycleId === context.nextCycleId;

export const UX_SIGN_OFF_COLUMN = "UX Sign-off";

export const decisionsSectionPredicate: NonNullable<BuiltinView["sectionPredicate"]> = (
  sectionTitle,
  context,
) => {
  const title = sectionTitle.trim().toLowerCase();
  if (title === UX_SIGN_OFF_COLUMN.toLowerCase()) return true;
  return (context.currentUserNames ?? []).some(
    (name) => name.trim() !== "" && title === `${name.trim().toLowerCase()} review`,
  );
};

export const decisionsPredicate: BuiltinView["predicate"] = (task, context) =>
  decisionsSectionPredicate(task.section ?? "", context);

export const BUILTIN_VIEWS: readonly BuiltinView[] = [
  {
    id: BUILTIN_VIEW_IDS.myTasks,
    title: "My Tasks",
    builtin: true,
    predicate: myTasksPredicate,
  },
  {
    id: BUILTIN_VIEW_IDS.overdue,
    title: "Overdue",
    builtin: true,
    predicate: overduePredicate,
  },
  {
    id: BUILTIN_VIEW_IDS.blocked,
    title: "Blocked",
    builtin: true,
    predicate: blockedPredicate,
  },
  {
    id: BUILTIN_VIEW_IDS.blockedByMe,
    title: "Blocked by me",
    builtin: true,
    predicate: blockedByMePredicate,
  },
  {
    id: BUILTIN_VIEW_IDS.agents,
    title: "Agents",
    builtin: true,
    predicate: agentsPredicate,
  },
  {
    id: BUILTIN_VIEW_IDS.currentCycle,
    title: "Current cycle",
    builtin: true,
    predicate: currentCyclePredicate,
    available: (context) => Boolean(context.cyclesEnabled && context.currentCycleId),
  },
  {
    id: BUILTIN_VIEW_IDS.nextCycle,
    title: "Next cycle",
    builtin: true,
    predicate: nextCyclePredicate,
    available: (context) => Boolean(context.cyclesEnabled && context.nextCycleId),
  },
  {
    id: BUILTIN_VIEW_IDS.decisions,
    title: "Decisions",
    builtin: true,
    predicate: decisionsPredicate,
    sectionPredicate: decisionsSectionPredicate,
    hideEmptySections: true,
  },
];

const builtinViewsById = new Map(
  BUILTIN_VIEWS.map((view) => [view.id, view] as const),
);

export const isBuiltinViewId = (id: string | undefined): id is BuiltinViewId =>
  id != null && builtinViewsById.has(id as BuiltinViewId);

export const builtinViewIdFromViewParam = (
  value: string | null | undefined,
): BuiltinViewId | undefined => {
  const candidate = String(value ?? "").trim().toLowerCase();
  if (!candidate.startsWith("builtin:")) return undefined;
  return isBuiltinViewId(candidate) ? candidate : undefined;
};

export const isBuiltinView = (view: BoardView): view is BuiltinView =>
  isBuiltinViewId(view.id);

export const viewTabPreferenceKey = (
  projectId: ProjectId | number | undefined,
  viewId: string,
) => (isBuiltinViewId(viewId) ? `${projectId ?? 0}:${viewId}` : viewId);

export const viewTabIsShown = (
  viewId: string,
  options: {
    projectId: ProjectId | number | undefined;
    defaultViewId: string | undefined;
    activeViewId: string | undefined;
    hiddenViewTabIds: Record<string, boolean | undefined>;
    keepOpenViewVisible: boolean;
  },
) => {
  if (viewId === options.defaultViewId) return true;
  const hidden = options.hiddenViewTabIds[viewTabPreferenceKey(options.projectId, viewId)] === true;
  if (!hidden) return true;
  return options.keepOpenViewVisible && viewId === options.activeViewId;
};

export const getBuiltinView = (id: string | undefined) =>
  isBuiltinViewId(id) ? builtinViewsById.get(id) : undefined;

export const buildBuiltinViewContext = (
  project: IProject | null | undefined,
  currentUserId?: UserId | number | null,
  now?: Date | number,
  currentUserDisplayName?: string | null,
  leaveFinishedOut = false,
): BuiltinViewContext => {
  const cycleWindow = resolveCycleWindow(project?.cycles ?? [], now);
  const displayName = currentUserDisplayName?.trim() || (currentUserId == null
    ? undefined
    : (project?.members ?? []).find(
        (member) => member.userId === currentUserId && !member.agentId,
      )?.user?.displayName?.trim());
  return {
    currentUserId,
    currentUserNames: displayName
      ? [...new Set([displayName, displayName.split(/\s+/)[0]])]
      : [],
    now,
    doneSectionTitles: doneColumnTitles(project?.section ?? []),
    leaveFinishedOut,
    cyclesEnabled: project?.cyclesEnabled,
    currentCycleId: cycleWindow.current?.id ?? null,
    nextCycleId: cycleWindow.next?.id ?? null,
  };
};

export const getActiveBoardViewId = (
  project: IProject | null | undefined,
  activeBuiltinViews: Record<number, string>,
) => {
  if (!project) return undefined;
  const builtinViewId = activeBuiltinViews[project.id];
  const builtinView = getBuiltinView(builtinViewId);
  if (builtinView && (!builtinView.available || builtinView.available(buildBuiltinViewContext(project)))) {
    return builtinViewId;
  }
  return (
    project.project_view?.user_project_views[0]?.appliedView?.id ??
    project.project_view?.default_view_id
  );
};

export const getViewToActivateWhenHidden = (
  project: IProject | null | undefined,
  activeBuiltinViews: Record<number, string>,
  views: readonly BoardView[],
  hiddenViewId: string,
): BoardView | undefined => {
  if (!project) return undefined;
  if (getActiveBoardViewId(project, activeBuiltinViews) !== hiddenViewId) return undefined;
  const defaultViewId = project.project_view?.default_view_id;
  if (!defaultViewId || defaultViewId === hiddenViewId) return undefined;
  return views.find((view) => view.id === defaultViewId);
};

export const getHiddenOpenViewToLeave = (
  project: IProject | null | undefined,
  activeBuiltinViews: Record<number, string>,
  views: readonly BoardView[],
  hiddenViewTabIds: Record<string, boolean | undefined>,
): BoardView | undefined => {
  const activeViewId = getActiveBoardViewId(project, activeBuiltinViews);
  if (!project || !activeViewId) return undefined;
  const shown = viewTabIsShown(activeViewId, {
    projectId: project.id,
    defaultViewId: project.project_view?.default_view_id,
    activeViewId,
    hiddenViewTabIds,
    keepOpenViewVisible: false,
  });
  if (shown) return undefined;
  return getViewToActivateWhenHidden(project, activeBuiltinViews, views, activeViewId);
};
