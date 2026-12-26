import type { IProject, IProjectsAll } from "@/models/model";
import { type BoardTasksPayload, hydrateBoardWithPayload, isBoardPayloadHydrated } from "@/utils/api/Homepage";
import { getViewFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import type { useLandingBoardAccess, useLandingBoardQuery } from "./LandingPage";
import type { LandingPageInput } from "./LandingPageShared";
import type { useLandingBoardSurface } from "./useLandingBoardSurface";

export type SurfaceResolution = {
  key: string;
  origin: "indexeddb" | "network";
  appliedLayout: "board" | "table";
  userChangeVersionAtApply: number;
};

export type BoardAccessState = {
  key: string;
  status: "pending" | "local" | "authorized" | "denied";
};

export type NetworkAccessState = {
  key: string;
  generation: number;
  requestId: string | null;
};

export type useLandingBoardAccessContext = Pick<LandingPageInput, "slugsProp" | "user">;

export type useLandingBoardQueryContext = Pick<LandingPageInput, "user"> &
  Pick<ReturnType<typeof useLandingBoardAccess>, "slugs" | "requestedProjectId" | "latestBoardAuthorizationProofRef" | "pilotExplicitlyDisabled" | "setNetworkAccess" | "boardAccessKey" | "localDatabasePilotEnabled" | "setBoardAccess" | "publishAuthorizedLocalBoard" | "revokeActiveBoard" | "queryClient" | "cancelPreparedLocalPublication" | "isMblForChat" | "releaseSecondaryStartup" | "secondaryStartupEnabled" | "boardAccess" | "networkAccess" | "readinessTraceScope">;

export type useLandingBoardHydrationContext = Pick<LandingPageInput, "user"> &
  Pick<ReturnType<typeof useLandingBoardAccess>, "slugs" | "surfaceResolutionRef" | "lastObservedBoardLayoutRef" | "boardLayout" | "pendingProgrammaticSurfaceRef" | "surfaceInitializationKey" | "userSurfaceChangeVersionRef" | "requestedSurface" | "boardLayoutPreference" | "setBoardLayout" | "setSurfaceInitializedFor" | "searchParams" | "surfaceInitializedFor" | "currentView" | "router" | "queryClient"> &
  Pick<ReturnType<typeof useLandingBoardSurface>, "setShowAiChatInterface" | "pinnedProject" | "projectIndex" | "hydrationFailedProjectId" | "welcomeAiHandledRef" | "setAiChatExplicitOpenAt" | "pathname" | "setProjectLookupFailed" | "hydrationRetryAttemptsRef" | "setHydrationFailedProjectId" | "hydratingRef" | "setHydrationRetryToken" | "hydrationRetryToken"> &
  Pick<ReturnType<typeof useLandingBoardQuery>, "data" | "dataFetching" | "refetchProjects">;

export const resolveLocalDatabasePilot = (
  isGuest: boolean,
  pilotParameter: string | null | undefined,
  syncedBoardPilotEnabled: boolean,
): boolean =>
  !isGuest &&
  (pilotParameter === "0"
    ? false
    : pilotParameter === "1"
      ? true
      : syncedBoardPilotEnabled)

export const findLocalBoardProject = (
  localData: IProjectsAll | undefined,
  accountId: number,
  projectId: number,
): IProject | undefined =>
  localData?.accountId === accountId && localData.dataOrigin === "indexeddb"
    ? localData.updatedProjects.find((project) => project.id === projectId)
    : undefined

export const isWaitingForBoardHydration = (
  currentProject: IProject | undefined,
  hydrationFailedProjectId: number | null,
): boolean =>
  Boolean(
    currentProject &&
    !isBoardPayloadHydrated(currentProject) &&
    hydrationFailedProjectId !== currentProject.id
  )

export const repairBoardUrlParams = (
  params: URLSearchParams,
  currentProject: IProject,
  slugs: string | number,
  currentView: string | null | undefined,
): boolean => {
  let shouldReplaceUrl = false;
  const allViews = currentProject.project_view?.allViews
  const viewMetadataReady = Array.isArray(allViews)
  const urlId = params.get('id');
  if (!urlId || urlId === '' || urlId === 'undefined' || urlId === 'null' || urlId !== slugs.toString()) {
    params.set('id', slugs.toString());
    if (currentView) {
      params.set('view', currentView);
    }
    shouldReplaceUrl = true;
  }

  const viewSlug = params.get('view')
  const hasValidViewSlug = viewSlug === "default" || allViews?.some((view) => view.slug === viewSlug)
  if (viewMetadataReady && !hasValidViewSlug) {
    const resolvedView = getViewFromProject(currentProject)
    const resolvedViewSlug = resolvedView?.type === "Applied"
      ? resolvedView.view.slug
      : resolvedView?.type === "Unsaved"
        ? currentProject.project_view?.user_project_views[0]?.appliedView?.slug ?? "default"
        : resolvedView?.type === "Default"
          ? "default"
          : undefined
    if (resolvedViewSlug) {
      params.set('view', resolvedViewSlug)
      shouldReplaceUrl = true
    }
  } else if (!viewMetadataReady && !viewSlug) {
    params.set('view', 'default')
    shouldReplaceUrl = true
  }
  return shouldReplaceUrl
}

export const hydrateCachedBoard = (
  old: IProjectsAll | undefined,
  projectId: number,
  boardPayload: BoardTasksPayload,
): IProjectsAll | undefined => {
  if (!old?.updatedProjects) return old
  const idx = old.updatedProjects.findIndex((p) => p.id === projectId)
  if (idx < 0 || isBoardPayloadHydrated(old.updatedProjects[idx])) return old
  const updated = [...old.updatedProjects]
  updated[idx] = hydrateBoardWithPayload(updated[idx], boardPayload)
  return { ...old, updatedProjects: updated }
}

export const buildPreviousBoardCookie = (
  slugs: string | number,
  currentView: string | null | undefined,
  currentProject: IProject,
): string => {
  const activeView = getViewFromProject(currentProject);
  let viewToStore = currentView;
  if (!viewToStore && activeView && activeView.type === "Applied") {
    viewToStore = activeView.view.slug ?? null;
  }
  return `project-${slugs}|&|${viewToStore || ''}`;
}
