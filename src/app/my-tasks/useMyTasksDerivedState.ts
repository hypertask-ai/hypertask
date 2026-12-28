import { useMemo } from "react";
import { applyMyTasksView, filterMyTasksByPriority, overdueCountForMyTasksView, sortMyTasksViewSections, type MyTasksTask } from "@/lib/myTasksFiltering";
import { groupMyTasksByTime, splitTabOverdueCounts, type MyTasksBoardTask } from "@/lib/myTasksGrouping";
import type { ProjectId } from "@/lib/ids";
import { mergeActiveViewOverdueCounts, type MyTasksViewOverdueCounts } from "@/lib/myTasksOverdueCountUtils";
import { DEFAULT_MY_TASKS_VIEW_CONFIG, effectiveMyTasksGroupBy, parseMyTasksViewConfig, type MyTasksBoardMetadata, type MyTasksSavedView, type MyTasksViewConfig } from "@/models/MyTasksView";
import type { ISection } from "@/models/model";
import type { IPrioritiesConstants } from "@/lib/constants/constants";
import type { RunningTimeEntry } from "@/hooks/Task Detail/useTimeTracking";

type MyTasksDerivedStateInput = { views: MyTasksSavedView[]; activeViewId: number | null; viewConfig: MyTasksViewConfig; sections: ISection[]; prioritySelection: IPrioritiesConstants[]; boards: MyTasksBoardMetadata[]; runningTimerEntries: RunningTimeEntry[] | undefined; splitIndex: number; dateFilterVersion: number; remoteOverdueCounts: MyTasksViewOverdueCounts };

export function useMyTasksDerivedState({ views, activeViewId, viewConfig, sections, prioritySelection, boards, runningTimerEntries, splitIndex, dateFilterVersion, remoteOverdueCounts }: MyTasksDerivedStateInput) {
  const activeView = views.find((view) => view.id === activeViewId);
  const baselineConfig = parseMyTasksViewConfig(
    activeView?.config ?? DEFAULT_MY_TASKS_VIEW_CONFIG,
  );
  const dirty = JSON.stringify(viewConfig) !== JSON.stringify(baselineConfig);
  const selectedPriorities = prioritySelection;
  const priorityFilteredSections = useMemo(
    () => filterMyTasksByPriority(sections, selectedPriorities),
    [sections, selectedPriorities]
  );
  const groupBy = effectiveMyTasksGroupBy(viewConfig);
  const availableBoards = useMemo(() => {
    if (!viewConfig.boardIds) return boards;
    const selected = new Set(viewConfig.boardIds);
    return boards.filter((board) => selected.has(board.id));
  }, [boards, viewConfig.boardIds]);
  const boardSplitSources = useMemo(
    () => availableBoards.map((board) => ({ projectId: board.id })),
    [availableBoards],
  );
  const runtimeContext = useMemo(() => {
    if (!Array.isArray(runningTimerEntries)) return {};
    return {
      runningTaskIds: new Set(runningTimerEntries.map((timer) => timer.taskId)),
    };
  }, [runningTimerEntries]);
  const allTasksForBoardTabs = useMemo(() => {
    if (groupBy !== "time") return [];
    const now = new Date();
    const selectedBoards = viewConfig.boardIds
      ? new Set(viewConfig.boardIds)
      : null;
    const flat = sections
      .filter(
        (section) =>
          !selectedBoards ||
          (section.projectId !== undefined && selectedBoards.has(section.projectId)),
      )
      .flatMap((section) => section.items as MyTasksTask[]);
    return applyMyTasksView(flat, viewConfig, now, {
      applyFilterSettings: true,
      runtimeContext,
    });
  }, [
    dateFilterVersion,
    groupBy,
    runtimeContext,
    sections,
    viewConfig,
  ]);
  const viewFilteredSections = useMemo(() => {
    const now = new Date();
    if (groupBy === "time") {
      const selectedBoardId =
        splitIndex === 0
          ? null
          : availableBoards[splitIndex - 1]?.id ?? null;
      const scopedTasks =
        selectedBoardId === null
          ? allTasksForBoardTabs
          : allTasksForBoardTabs.filter(
              (task) => (task.project?.id ?? task.projectId) === selectedBoardId,
            );
      return groupMyTasksByTime(scopedTasks as (MyTasksTask & MyTasksBoardTask)[], now).sections;
    }
    const selectedBoards = viewConfig.boardIds
      ? new Set(viewConfig.boardIds)
      : null;
    const boardSections = sections.filter(
      (section) =>
        !selectedBoards ||
        (section.projectId !== undefined && selectedBoards.has(section.projectId)),
    );
    const next = boardSections.map((section) => ({
      ...section,
      items: applyMyTasksView(
        section.items as MyTasksTask[],
        viewConfig,
        now,
        {
          applyFilterSettings: true,
          runtimeContext,
        },
      ),
    }));
    return sortMyTasksViewSections(next, viewConfig, now);
  }, [
    splitIndex,
    allTasksForBoardTabs,
    availableBoards,
    dateFilterVersion,
    groupBy,
    runtimeContext,
    sections,
    viewConfig,
  ]);
  const filteredSections = viewFilteredSections;
  const totalCount = useMemo(() => {
    if (groupBy === "time") {
      return allTasksForBoardTabs.length;
    }
    return filteredSections.reduce(
      (total, section) => total + section.items.length,
      0,
    );
  }, [allTasksForBoardTabs.length, filteredSections, groupBy]);
const boardTabCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const task of allTasksForBoardTabs) {
      const boardId = task.project?.id ?? task.projectId;
      counts.set(boardId, (counts.get(boardId) ?? 0) + 1);
    }
    return counts;
  }, [allTasksForBoardTabs]);
  const tabLength = (index: number) => {
    if (groupBy === "time") {
      if (index === 0) return allTasksForBoardTabs.length;
      const boardId = availableBoards[index - 1]?.id;
      if (boardId === undefined) return 0;
      return boardTabCounts.get(boardId) ?? 0;
    }
    return index === 0 ? totalCount : filteredSections[index - 1]?.items.length ?? 0;
  };
  const viewOverdueCounts = useMemo(() => {
    const now = new Date();
    const options = {
      applyFilterSettings: true,
      runtimeContext,
    };
    const activeCount = overdueCountForMyTasksView(
      sections,
      viewConfig,
      now,
      options,
    );
    return mergeActiveViewOverdueCounts(
      remoteOverdueCounts,
      activeViewId,
      activeCount,
    );
  }, [
    activeViewId,
    dateFilterVersion,
    remoteOverdueCounts,
    runtimeContext,
    sections,
    viewConfig,
  ]);

  const splitOverdueCounts = useMemo(
    () =>
      splitTabOverdueCounts(
        groupBy,
        allTasksForBoardTabs as (MyTasksTask & MyTasksBoardTask)[],
        availableBoards as (MyTasksBoardMetadata & { id: ProjectId })[],
        filteredSections,
        new Date(),
      ),
    [
      allTasksForBoardTabs,
      availableBoards,
      dateFilterVersion,
      filteredSections,
      groupBy,
    ],
  );
  const tabOverdue = (index: number) => splitOverdueCounts[index] ?? 0;

  return { activeView, baselineConfig, dirty, priorityFilteredSections, groupBy, availableBoards, boardSplitSources, runtimeContext, allTasksForBoardTabs, viewFilteredSections, filteredSections, totalCount, boardTabCounts, tabLength, tabOverdue, viewOverdueCounts };
}
