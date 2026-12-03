import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import globalConstants from "@/lib/constants";
import taskDetailConfig from "@/lib/configs/taskDetail.config";
import { ITask, ITasksPlaylist } from "@/models/model";
import { fetchSingleTask } from "@/hooks/MultiPages/Tasks/useGetTask";
import globalAPIHandlers from "@/utils/api/global";
import {
  fetchCommentsHelper,
  getAllFollowers,
  getDraftsHelper,
} from "@/utils/api/Task Detail";

import { fetchScopedTaskDetail, fetchTaskDetailMeta, taskDetailReadKey, TASK_DETAIL_READ_FRESH_MS } from "@/lib/taskDetailReads";

const TASK_DETAIL_PREFETCH_STALE_TIME = 5 * 60 * 1000;

export type PrefetchTaskDetailTarget = {
  id: number;
  projectId: number;
  uniqueIndex?: number;
};

const getTargets = (
  task: ITask,
  tasksPlayList: ITasksPlaylist[],
  index: number,
) => {
  const playlistIndex = tasksPlayList.findIndex((item) => item.id === task.id);
  const activeIndex = playlistIndex >= 0 ? playlistIndex : index;
  const seenTaskIds = new Set<number>();

  return [activeIndex - 1, activeIndex, activeIndex + 1].reduce<PrefetchTaskDetailTarget[]>(
    (targets, taskIndex) => {
      const item = tasksPlayList[taskIndex];
      const taskId = item?.id ?? (taskIndex === activeIndex ? task.id : undefined);
      const projectId = item?.projectId ?? task.projectId;

      if (!taskId || !projectId || seenTaskIds.has(taskId)) return targets;

      seenTaskIds.add(taskId);
      targets.push({ id: taskId, projectId, uniqueIndex: item?.uniqueIndex ?? task.uniqueIndex });
      return targets;
    },
    [],
  );
};

export const usePrefetchTaskDetailTargets = ({
  userId,
}: {
  userId?: number;
}) => {
  const queryClient = useQueryClient();

  return useCallback((targets: PrefetchTaskDetailTarget[]) => {
    const prefetch = (
      queryKey: readonly unknown[],
      queryFn: () => Promise<unknown> | unknown,
    ) => {
      void queryClient
        .prefetchQuery({
          queryKey,
          queryFn,
          staleTime: TASK_DETAIL_PREFETCH_STALE_TIME,
        })
        .catch(() => undefined);
    };

    targets.forEach((target) => {
      if (userId) {
        if (target.uniqueIndex != null) void queryClient.prefetchQuery({
          queryKey: taskDetailReadKey(userId, target.id),
          queryFn: ({ signal }) => fetchScopedTaskDetail(target.id, target.projectId, target.uniqueIndex!, signal, { cache: "no-store", credentials: "same-origin" }),
          staleTime: TASK_DETAIL_READ_FRESH_MS,
        });
        void fetchTaskDetailMeta(queryClient, target.id, false, TASK_DETAIL_READ_FRESH_MS).catch(() => undefined);
      } else {
        prefetch(["task-", target.id], () => fetchSingleTask(target.id));
        prefetch([taskDetailConfig.queryKeys.priority, target.id], () =>
          globalAPIHandlers.getPriorityForTask(target.id),
        );
        prefetch([taskDetailConfig.queryKeys.estimate, target.id], () =>
          globalAPIHandlers.getEstimateForTask(target.id),
        );
        prefetch([taskDetailConfig.queryKeys.taskLabels, target.id], () =>
          globalAPIHandlers.getAllTaskLabels(target.id),
        );
        prefetch(["followersFor:", target.id], () => getAllFollowers(target.id));
      }
      prefetch([taskDetailConfig.queryKeys.moveTaskModal, target.projectId], () =>
        globalAPIHandlers.getSectionsForMoveTask(target.projectId),
      );

      if (!userId) return;

      prefetch([globalConstants.CommentsTQPrefixKey, target.id], () =>
        fetchCommentsHelper(target.id, userId, queryClient),
      );
      prefetch(["draft for [task,userId]:", target.id, userId], () =>
        getDraftsHelper(target.id, userId),
      );
    });
  }, [queryClient, userId]);
};

export const usePrefetchTaskDetail = ({
  task,
  tasksPlayList,
  index,
  userId,
}: {
  task: ITask;
  tasksPlayList: ITasksPlaylist[];
  index: number;
  userId?: number;
}) => {
  const prefetchTaskDetailTargets = usePrefetchTaskDetailTargets({ userId });

  return useCallback(() => {
    prefetchTaskDetailTargets(getTargets(task, tasksPlayList, index));
  }, [index, prefetchTaskDetailTargets, task, tasksPlayList]);
};

type CardIntentState = {
  at: number;
  count: number;
  onKeyDown: (event: KeyboardEvent) => void;
};

const cardIntentStates = new WeakMap<Document, CardIntentState>();

export const listenForCardIntent = (
  card: HTMLElement | null,
  prefetch: () => void,
  isActivated = false,
) => {
  if (!card) return;
  const doc = card.ownerDocument;
  let current = cardIntentStates.get(doc);
  if (!current) {
    const created: CardIntentState = {
      at: 0,
      count: 0,
      onKeyDown: (event: KeyboardEvent) => {
        if (!event.metaKey && !event.ctrlKey && !event.altKey) created.at = Date.now();
      },
    };
    cardIntentStates.set(doc, created);
    doc.addEventListener("keydown", created.onKeyDown, true);
    current = created;
  }
  const state = current;
  state.count += 1;
  if (isActivated && Date.now() - state.at < 1000) prefetch();
  card.addEventListener("pointerdown", prefetch, { passive: true });
  return () => {
    card.removeEventListener("pointerdown", prefetch);
    state.count -= 1;
    if (state.count <= 0) {
      doc.removeEventListener("keydown", state.onKeyDown, true);
      cardIntentStates.delete(doc);
    }
  };
};
