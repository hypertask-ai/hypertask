import type { QueryClient } from "@tanstack/react-query";
import type { IProject, IProjectsAll, ITask } from "@/models/model";
import { isBoardRevocationTombstoned } from "@/lib/boardSync/revocationTombstone";
import { getNextRouterAwareHistoryState } from "./nextHistoryState";
import type { UserId, ProjectId, TaskId } from "@/lib/ids";

export class TaskAccessDeniedError extends Error {}

export const cachedTaskDetailKey = (accountId: UserId | number, taskId: TaskId | number) =>
  ["cached-task-detail", accountId, taskId] as const;

export type CachedTaskDetailLocation = {
  accountId: UserId | number;
  taskId: TaskId | number;
  projectId: ProjectId | number;
  uniqueIndex: number;
};

export function findCachedTaskDetail(
  queryClient: QueryClient,
  accountId: UserId | number,
  projectId: ProjectId | number,
  uniqueIndex: number,
  suppliedTask?: ITask,
): ITask | undefined {
  if (isBoardRevocationTombstoned(accountId as UserId, projectId as ProjectId)) return;
  const matches = (task: ITask | undefined): task is ITask =>
    !!task && task.projectId === projectId && task.uniqueIndex === uniqueIndex &&
    task.status !== "Deleted" && (task.description_ === null || typeof task.description_?.content === "string");
  const projects = queryClient.getQueryData<IProjectsAll>(["projectsAll"]);
  const project = projects?.accountId === accountId
    ? projects.updatedProjects.find((item) => item.id === projectId)
    : undefined;
  const board = queryClient.getQueryData<{ tasks: ITask[]; project?: IProject }>([
    "boardTasks", accountId, projectId,
  ]);
  const tasks = [
    ...(project?.tasks ?? []),
    ...(project?.section?.flatMap((section) => section.items) ?? []),
    ...(board?.tasks ?? []),
    ...queryClient.getQueriesData<ITask>({ queryKey: ["cached-task-detail", accountId] }).map(([, task]) => task),
  ];
  const task = matches(suppliedTask) ? suppliedTask : tasks.find(matches);
  if (!task || queryClient.getQueryState(cachedTaskDetailKey(accountId, task.id))?.error instanceof TaskAccessDeniedError) return;
  return { ...task, subTasks: task.subTasks ?? [], project: task.project ?? project ?? board?.project };
}

export function openCachedTaskDetail({
  queryClient, accountId, projectId, uniqueIndex, href, replace = false, task,
}: {
  queryClient: QueryClient;
  accountId: UserId | number;
  projectId: ProjectId | number;
  uniqueIndex: number;
  href: string;
  replace?: boolean;
  task?: ITask;
}): boolean {
  const cached = findCachedTaskDetail(queryClient, accountId, projectId, uniqueIndex, task);
  if (!cached) return false;
  queryClient.setQueryData(cachedTaskDetailKey(accountId, cached.id), cached);
  const location: CachedTaskDetailLocation = { accountId, taskId: cached.id, projectId, uniqueIndex };
  const state = {
    ...getNextRouterAwareHistoryState(window.history.state),
    cachedTaskDetail: location,
  };
  window.history[replace ? "replaceState" : "pushState"](state, "", href);
  window.dispatchEvent(new Event("cached-task-detail-navigation"));
  window.scrollTo(0, 0);
  return true;
}

export function openSavedComposeTask(fastOpen: boolean, openCached: () => boolean): boolean {
  return fastOpen && openCached();
}

export function cachedTaskDetailLocation(
  pathname: string | null,
  accountId: UserId | number | null,
  state: { cachedTaskDetail?: CachedTaskDetailLocation } | null,
): CachedTaskDetailLocation | undefined {
  const location = state?.cachedTaskDetail;
  if (!location || accountId === null || location.accountId !== accountId) return;
  if (pathname !== `/detail/project-${location.projectId}/${location.uniqueIndex}`) return;
  if (isBoardRevocationTombstoned(accountId as UserId, location.projectId as ProjectId)) return;
  return location;
}

const LONGEST_HELD_PICTURE_MS = 1000;
let newPicture: { drawn: Promise<void>; show: () => void } | undefined;

export const shownTicketPath = () => [...document.querySelectorAll<HTMLElement>("#title-input")]
  .find((title) => title.getClientRects().length > 0)
  ?.closest("[data-task-detail-path]")?.getAttribute("data-task-detail-path");

export function holdPictureOnWayToBoard(event: NavigateEvent) {
  if (event.navigationType !== "traverse" || !event.canIntercept || event.hasUAVisualTransition ||
      !document.startViewTransition || new URL(event.destination.url).pathname !== "/project" ||
      window.location.pathname === "/project" || !shownTicketPath()) return;
  let show = () => {};
  const drawn = new Promise<void>((resolve) => {
    show = resolve;
    window.setTimeout(resolve, LONGEST_HELD_PICTURE_MS);
  });
  newPicture = { drawn, show };
  event.intercept({ focusReset: "manual", handler: () => drawn });
}

export function leaveTicket(leave: () => void) {
  if (!newPicture) return leave();
  const { drawn } = newPicture;
  const swap = document.startViewTransition(async () => {
    leave();
    await drawn;
    await new Promise((scrollRestored) => window.setTimeout(scrollRestored, 0));
  });
  void Promise.allSettled([swap.ready]).then(() => swap.skipTransition());
}

export function showNewPicture() {
  newPicture?.show();
  newPicture = undefined;
}
