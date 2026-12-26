import { useCallback, useMemo } from "react";
import type { CalendarState } from "./useCalendarView";
import { calendarSettingsPatch, canonicalCalendarViewState, checkedProjectIds, checkedProjectsRecord, findCalendarView, type CalendarViewState } from "./calendarViewHelpers";
import { DEFAULT_CALENDAR_SETTINGS, DEFAULT_CALENDAR_TASK_FILTERS, DEFAULT_CALENDAR_VIEWS, sanitizeCalendarViewsPreference, type CalendarEverythingOverride, type CalendarViewsOperation, type CalendarViewsPreference } from "@/models/Calendar/model";
import { fetchUserPreference, USER_PREFERENCES_QUERY_KEY, type IUserPreferences } from "@/hooks/General/useGetUserPreferences";
import { patchJson } from "@/lib/httpClient";
import { notifyError } from "@/lib/errors/userError";

export function useCalendarViewStateSync({
  setCurrentDate, currentView, setCurrentView, calendarSettings, setCalendarSettings, currentDay, checkedProjects, setCheckedProjects, taskFilters, setTaskFilters,
  calendarSort, setCalendarSort, queryClient, calendarViews, hasInteractedWithCalendarState, calendarViewsWriteQueue, calendarViewsWriteVersion, calendarViewsNeedServerState,
}: CalendarState) {
  const applyCalendarViewState = useCallback(
    (
      view: CalendarViewState | null,
      everything: CalendarEverythingOverride | null = null,
    ) => {
      const state = view ?? everything;
      if (!state) {
        setCheckedProjects({});
        setTaskFilters(DEFAULT_CALENDAR_TASK_FILTERS);
        setCalendarSettings(DEFAULT_CALENDAR_SETTINGS);
        setCurrentView("week");
        setCalendarSort(null);
        return;
      }

      setCheckedProjects(checkedProjectsRecord(state.checkedProjects));
      setTaskFilters(state.taskFilters);
      setCalendarSettings(calendarSettingsPatch(state.settings));
      if (state.settings.view === "day") setCurrentDate(currentDay);
      setCurrentView(state.settings.view);
      setCalendarSort(state.sort);
    },
    [
      setCalendarSettings,
      setCalendarSort,
      setCheckedProjects,
      setCurrentView,
      setTaskFilters,
      currentDay,
    ],
  );
  const applyStoredCalendarViewState = useCallback(
    (value: unknown) => {
      const preference =
        sanitizeCalendarViewsPreference(value) ?? DEFAULT_CALENDAR_VIEWS;
      const appliedView = findCalendarView(calendarViews, preference.appliedViewId);
      applyCalendarViewState(appliedView ?? null, preference.everything ?? null);
    },
    [applyCalendarViewState, calendarViews],
  );

  const persistCalendarViews = useCallback(
    async (
      operation: CalendarViewsOperation,
      calendarViews: CalendarViewsPreference,
    ) => {
      const writeVersion = ++calendarViewsWriteVersion.current;
      queryClient.setQueryData<IUserPreferences>(
        USER_PREFERENCES_QUERY_KEY,
        (current) =>
          current ? { ...current, calendarViews } : current,
      );

      try {
        const request = calendarViewsWriteQueue.current
          .catch((queueError: unknown) => {
            console.warn("[calendar-view-state] Previous calendar views write failed", queueError instanceof Error ? queueError.message : String(queueError));
          })
          .then(async () => {
            try {
              return await patchJson("/api/users/preferences", {
                calendarViewsOperation: operation,
              });
            } catch (error) {
              await queryClient.invalidateQueries({
                queryKey: USER_PREFERENCES_QUERY_KEY,
                refetchType: "none",
              });
              const preferences = await queryClient.fetchQuery({
                queryKey: USER_PREFERENCES_QUERY_KEY,
                queryFn: () => fetchUserPreference(false),
                staleTime: 0,
              });
              applyStoredCalendarViewState(preferences.calendarViews);
              if (writeVersion !== calendarViewsWriteVersion.current) {
                calendarViewsNeedServerState.current = true;
              }
              throw error;
            }
          });
        calendarViewsWriteQueue.current = request;
        const settings = await request;
        if (writeVersion === calendarViewsWriteVersion.current) {
          queryClient.setQueryData<IUserPreferences>(
            USER_PREFERENCES_QUERY_KEY,
            settings,
          );
          if (calendarViewsNeedServerState.current) {
            applyStoredCalendarViewState(
              settings.calendarViews,
            );
            calendarViewsNeedServerState.current = false;
          }
        }
        return true;
      } catch (error) {
        console.error("Could not save calendar view preference:", error);
        notifyError(error, { action: "save-calendar-views", fallback: "Could not save calendar views" });
        return false;
      }
    },
    [applyStoredCalendarViewState, queryClient],
  );
  const setCurrentViewFromInteraction: typeof setCurrentView = useCallback(
    (value) => {
      hasInteractedWithCalendarState.current = true;
      if (value === "day") setCurrentDate(currentDay);
      setCurrentView(value);
    },
    [setCurrentView, setCurrentDate, currentDay],
  );
  const setCalendarSortFromInteraction: typeof setCalendarSort = useCallback(
    (value) => {
      hasInteractedWithCalendarState.current = true;
      setCalendarSort(value);
    },
    [setCalendarSort],
  );

  const currentCalendarView = useMemo<CalendarViewState>(
    () => ({
      ...canonicalCalendarViewState({
        checkedProjects: checkedProjectIds(checkedProjects),
        taskFilters,
        settings: {
          weekStartsOn: calendarSettings.weekStartsOn,
          showWeekends: calendarSettings.showWeekends,
          view: currentView,
        },
        sort: calendarSort,
      }),
    }),
    [
      calendarSettings,
      calendarSort,
      checkedProjects,
      currentView,
      taskFilters,
    ],
  );

  return { applyCalendarViewState, persistCalendarViews, setCurrentViewFromInteraction, setCalendarSortFromInteraction, currentCalendarView };
}

export type CalendarViewStateSync = ReturnType<typeof useCalendarViewStateSync>;
