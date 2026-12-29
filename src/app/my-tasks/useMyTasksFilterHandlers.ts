"use client";

import {
  useCallback,
  useMemo,
  type Dispatch,
  type SetStateAction,
} from "react";
import type {
  CalendarLabelSummary,
  CalendarUserSummary,
} from "@/lib/calendarSync/contract";
import {
  emptyFilterSettings,
  type SerializableFilterSettings,
} from "@/lib/filterSettingsMutations";
import type { ProjectId } from "@/lib/ids";
import type { IPrioritiesConstants } from "@/lib/constants/constants";
import type { MyTasksBoardMetadata, MyTasksViewConfig } from "@/models/MyTasksView";

type MyTasksFilterHandlersInput = {
  boards: MyTasksBoardMetadata[];
  updateViewConfig: (
    next: MyTasksViewConfig | ((current: MyTasksViewConfig) => MyTasksViewConfig),
  ) => void;
  setPrioritySelection: Dispatch<SetStateAction<IPrioritiesConstants[]>>;
};

export function useMyTasksFilterHandlers({
  boards,
  updateViewConfig,
  setPrioritySelection,
}: MyTasksFilterHandlersInput) {
  const myTasksFilterMembers = useMemo<CalendarUserSummary[]>(() => {
    const map = new Map<number, CalendarUserSummary>();
    for (const board of boards) {
      for (const member of board.members ?? []) {
        map.set(member.id, {
          id: member.id,
          displayName: member.displayName,
          photoURL: member.photoURL,
        });
      }
    }
    return [...map.values()];
  }, [boards]);

  const myTasksFilterLabels = useMemo<CalendarLabelSummary[]>(() => {
    return boards.flatMap((board) =>
      board.labels.map((label) => ({
        id: label.id,
        value: label.name,
        projectId: board.id as ProjectId,
      })),
    );
  }, [boards]);

  const onFilterSettingsChange = useCallback(
    (next: SerializableFilterSettings) => {
      updateViewConfig((current) => {
        const hasStarredFilter = next.addedFilters.some(
          (filter) => filter.type === "Starred",
        );
        const keepNotStarred =
          current.filters.starred === false && !hasStarredFilter;
        return {
          ...current,
          filters: {
            ...current.filters,
            priorityIds: [],
            labelIds: [],
            sizeIds: [],
            starred: keepNotStarred ? false : null,
            dueDate: null,
            createdRange: null,
            updatedRange: null,
          },
          filterSettings: next,
        };
      });
    },
    [updateViewConfig],
  );

  const onClearAllFilters = useCallback(() => {
    updateViewConfig((current) => ({
      ...current,
      filters: {
        ...current.filters,
        priorityIds: [],
        labelIds: [],
        sizeIds: [],
        starred: null,
        dueDate: null,
        createdRange: null,
        updatedRange: null,
        sectionIds: [],
        showDone: false,
        showSnoozed: false,
      },
      filterSettings: emptyFilterSettings(),
    }));
  }, [updateViewConfig]);

  const onClearNotStarred = useCallback(() => {
    updateViewConfig((current) => ({
      ...current,
      filters: {
        ...current.filters,
        starred: null,
      },
    }));
  }, [updateViewConfig]);

  const togglePriority = (priority: IPrioritiesConstants) =>
    setPrioritySelection((current) =>
      current.some((p) => p.priority_index === priority.priority_index)
        ? current.filter((p) => p.priority_index !== priority.priority_index)
        : [...current, priority],
    );

  return {
    myTasksFilterMembers,
    myTasksFilterLabels,
    onFilterSettingsChange,
    onClearAllFilters,
    onClearNotStarred,
    togglePriority,
  };
}
