import { useCallback, useEffect, useRef } from "react";
import {
  readCalendarSessionDraft,
  resolveCalendarSessionDraft,
} from "@/lib/calendarSessionDraft";
import { findCalendarView } from "./calendarViewHelpers";
import type { CalendarState } from "./useCalendarView";
import type { CalendarViewStateSync } from "./useCalendarViewStateSync";

export function useCalendarSync({
  accountId,
  viewState,
  setCurrentDate,
  currentView,
  setCurrentView,
  calendarSettings,
  currentDay,
  setCurrentDay,
  urlBaselineSyncPending,
  urlDeepLinkRef,
  checkedProjects,
  taskFilters,
  calendarSort,
  userPreferencesQuery,
  calendarViewsQuery,
  hasHydratedCalendarViews,
  hasInteractedWithCalendarState,
  skipNextCalendarSessionDraftWrite,
  calendarViewsPreference,
  calendarViews,
  appliedCalendarViewId,
}: { accountId: number; viewState: CalendarViewStateSync } & Pick<
  CalendarState,
  "setCurrentDate" | "currentView" | "setCurrentView" | "calendarSettings" | "currentDay" | "setCurrentDay"
  | "urlBaselineSyncPending" | "urlDeepLinkRef" | "checkedProjects" | "taskFilters" | "calendarSort" | "userPreferencesQuery" | "calendarViewsQuery"
  | "hasHydratedCalendarViews" | "hasInteractedWithCalendarState" | "skipNextCalendarSessionDraftWrite" | "calendarViewsPreference" | "calendarViews" | "appliedCalendarViewId"
>) {
  const { applyCalendarViewState, persistCalendarViews, setCurrentViewFromInteraction, setCalendarSortFromInteraction, currentCalendarView } = viewState;
  const initialCalendarViewState = useRef(
    JSON.stringify({
      checkedProjects,
      taskFilters,
      calendarSettings,
      currentView,
      calendarSort,
    }),
  );

  useEffect(() => {
    if (hasHydratedCalendarViews.current) return;
    const nextState = JSON.stringify({
      checkedProjects,
      taskFilters,
      calendarSettings,
      currentView,
      calendarSort,
    });
    if (initialCalendarViewState.current === nextState) return;
    if (urlBaselineSyncPending.current) {
      urlBaselineSyncPending.current = false;
      initialCalendarViewState.current = nextState;
      return;
    }
    hasInteractedWithCalendarState.current = true;
  }, [
    calendarSettings,
    calendarSort,
    checkedProjects,
    currentView,
    taskFilters,
  ]);

  const restoreUrlDeepLink = useCallback(() => {
    const { view, date } = urlDeepLinkRef.current;
    if (view) setCurrentView(view);
    if (date) {
      setCurrentDate(date);
      setCurrentDay(date);
    }
  }, [setCurrentView]);

  useEffect(() => {
    if (
      hasHydratedCalendarViews.current ||
      userPreferencesQuery.dataUpdatedAt === 0 ||
      calendarViewsQuery.dataUpdatedAt === 0
    ) {
      return;
    }
    hasHydratedCalendarViews.current = true;
    if (hasInteractedWithCalendarState.current) return;
    const sessionDraft = resolveCalendarSessionDraft(
      readCalendarSessionDraft(window.sessionStorage, accountId),
      appliedCalendarViewId,
    );
    if (sessionDraft) {
      skipNextCalendarSessionDraftWrite.current = true;
      applyCalendarViewState(sessionDraft);
      restoreUrlDeepLink();
      return;
    }
    const appliedView = findCalendarView(calendarViews, calendarViewsPreference.appliedViewId);
    if (appliedView) applyCalendarViewState(appliedView);
    else if (calendarViewsPreference.everything)
      applyCalendarViewState(null, calendarViewsPreference.everything);
    restoreUrlDeepLink();
  }, [
    applyCalendarViewState,
    accountId,
    appliedCalendarViewId,
    calendarViews,
    calendarViewsQuery.dataUpdatedAt,
    calendarViewsPreference,
    restoreUrlDeepLink,
    userPreferencesQuery.dataUpdatedAt,
  ]);

  return {
    applyCalendarViewState,
    persistCalendarViews,
    setCurrentViewFromInteraction,
    setCalendarSortFromInteraction,
    currentCalendarView,
  };
}
