import type { LandingPageInput } from "./LandingPageShared";
import type { useLandingBoardAccess, useLandingBoardQuery } from "./LandingPage";
import { HTPR_7865_AGENT_CREATOR_FILTER_FLAG } from "@/lib/flags/definitions/htpr-7865-agent-creator-filter";
import { HTPR_7776_DEFAULT_VIEW_FILTERS_FLAG } from "@/lib/flags/keys";
import { useFlag } from "@/hooks/useFlag";
import { showAIChatInterfaceAtom, openAiChatByDefaultAtom, aiChatAutoOpenSuppressedAtom, aiChatExplicitOpenAtAtom, aiChatPinnedAtom } from "@/store";
import { useRecoilState, useRecoilValue } from "@/lib/state";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { PROJECTS_ALL_QUERY_KEY } from "@/hooks/Homepage/useGetBoards";
import { IProjectsAll } from "@/models/model";
import { useSyncedBoardReadModel } from "@/hooks/Homepage/useSyncedBoardReadModel";
import { getBoardSyncPilotEnabled, persistBoardSyncPilotPreference } from "@/lib/boardSync/pilot";
import { shouldReleaseSecondaryStartupForTerminalBoard } from "@/lib/boardStartup/secondaryRequests";
import { getActiveBoardLayoutPreferenceFromProject, pinProjectToUrlView, resolveBoardLayoutFromSurface } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";

type useLandingBoardSurfaceContext = Pick<LandingPageInput, "user"> &
  Pick<ReturnType<typeof useLandingBoardAccess>, "setBoardAccess" | "boardAccessKey" | "setNetworkAccess" | "pilotParameter" | "setSyncedBoardPilotEnabled" | "setPilotPreferenceResolved" | "pilotPreferenceResolved" | "pilotExplicitlyDisabled" | "latestBoardAuthorizationProofRef" | "publishedAuthorizationKeyRef" | "localDatabasePilotEnabled" | "queryClient" | "requestedProjectId" | "slugs" | "isMblForChat" | "releaseSecondaryStartup" | "currentView" | "surfaceResolutionRef" | "surfaceInitializationKey" | "requestedSurface" | "boardLayoutPreference" | "boardLayout"> &
  Pick<ReturnType<typeof useLandingBoardQuery>, "refetchProjects" | "currentBoardAccessStatus" | "fetchedData" | "hasAccountOwnedNetworkData" | "dataFetching" | "projectsError" | "data" | "queryData">;


export function useLandingBoardSurface(context: useLandingBoardSurfaceContext) {
  const agentCreatorFilterEnabled = useFlag(HTPR_7865_AGENT_CREATOR_FILTER_FLAG)
  const defaultFiltersFixEnabled = useFlag(HTPR_7776_DEFAULT_VIEW_FILTERS_FLAG)
  const {
  setBoardAccess, boardAccessKey, setNetworkAccess, pilotParameter, setSyncedBoardPilotEnabled,
  setPilotPreferenceResolved, pilotPreferenceResolved, pilotExplicitlyDisabled, latestBoardAuthorizationProofRef, publishedAuthorizationKeyRef,
  refetchProjects, localDatabasePilotEnabled, queryClient, user, requestedProjectId,
  currentBoardAccessStatus, fetchedData, hasAccountOwnedNetworkData, dataFetching, projectsError,
  data, slugs, isMblForChat, queryData, releaseSecondaryStartup,
  currentView, surfaceResolutionRef, surfaceInitializationKey, requestedSurface, boardLayoutPreference,
  boardLayout,
  } = context;

const pathname = usePathname()
const [, setShowAiChatInterface] = useRecoilState(showAIChatInterfaceAtom)
const [, setAiChatExplicitOpenAt] = useRecoilState(aiChatExplicitOpenAtAtom)
const openAiChatByDefault = useRecoilValue(openAiChatByDefaultAtom)
const aiChatAutoOpenSuppressed = useRecoilValue(aiChatAutoOpenSuppressedAtom)
const aiChatPinned = useRecoilValue(aiChatPinnedAtom)
const welcomeAiHandledRef = useRef(false)
const hydratingRef = useRef<number | null>(null)
const hydrationRetryAttemptsRef = useRef<Record<number, number>>({})
const [hydrationRetryToken, setHydrationRetryToken] = useState(0)
const [hydrationFailedProjectId, setHydrationFailedProjectId] = useState<number | null>(null)
const [projectLookupFailed, setProjectLookupFailed] = useState(false)
useEffect(() => {
  setBoardAccess((current) =>
    current.key === boardAccessKey
      ? current
      : { key: boardAccessKey, status: "pending" },
  )
  setNetworkAccess((current) =>
    current.key === boardAccessKey
      ? current
      : {
          key: boardAccessKey,
          generation: 0,
          requestId: null,
        },
  )
  setProjectLookupFailed(false)
}, [boardAccessKey])

useEffect(() => {
  persistBoardSyncPilotPreference(pilotParameter)
  setSyncedBoardPilotEnabled(getBoardSyncPilotEnabled(pilotParameter))
  setPilotPreferenceResolved(true)
}, [pilotParameter])

const pilotWasExplicitlyDisabledRef = useRef(false)
useEffect(() => {
  if (!pilotPreferenceResolved) return
  if (pilotExplicitlyDisabled) {
    latestBoardAuthorizationProofRef.current = null
    publishedAuthorizationKeyRef.current = null
    pilotWasExplicitlyDisabledRef.current = true
    return
  }
  if (!pilotWasExplicitlyDisabledRef.current) return

  pilotWasExplicitlyDisabledRef.current = false
  latestBoardAuthorizationProofRef.current = null
  publishedAuthorizationKeyRef.current = null
  void refetchProjects()
}, [
  localDatabasePilotEnabled,
  pilotExplicitlyDisabled,
  pilotPreferenceResolved,
  refetchProjects,
])

useEffect(() => {
  if (!pilotExplicitlyDisabled) return
  const cached = queryClient.getQueryData<IProjectsAll>(PROJECTS_ALL_QUERY_KEY)
  if (cached?.accountId !== user.id || cached.dataOrigin !== "indexeddb") return

  void queryClient.resetQueries({
    queryKey: PROJECTS_ALL_QUERY_KEY,
    exact: true,
  })
}, [pilotExplicitlyDisabled, queryClient, user.id])

useSyncedBoardReadModel({
  enabled: localDatabasePilotEnabled,
  accountId: user.id,
  projectId: requestedProjectId,
  accessStatus: currentBoardAccessStatus,
  queryClient,
  networkData: fetchedData,
  networkReady: hasAccountOwnedNetworkData && !dataFetching && !projectsError,
})

const projectIndex = useMemo(() => {
  if (!data?.updatedProjects || !slugs) return -1;
  const targetId = parseInt(slugs);
  const index = data.updatedProjects.findIndex((project: any) => project.id.toString() === targetId.toString());
  return index >= 0 ? index : -1;
}, [data?.updatedProjects, slugs]);

useEffect(() => {
  if (!shouldReleaseSecondaryStartupForTerminalBoard({
    isMobile: isMblForChat,
    isFetching: dataFetching,
    hasNoBoards:
      hasAccountOwnedNetworkData && queryData?.updatedProjects.length === 0,
    hasNoSelectedBoard:
      hasAccountOwnedNetworkData && requestedProjectId == null,
    projectsError,
    accessDenied: currentBoardAccessStatus === "denied",
    projectLookupFailed,
    hydrationFailed: hydrationFailedProjectId != null,
  })) return;
  releaseSecondaryStartup();
}, [
  dataFetching,
  currentBoardAccessStatus,
  hasAccountOwnedNetworkData,
  hydrationFailedProjectId,
  isMblForChat,
  projectLookupFailed,
  projectsError,
  queryData?.updatedProjects.length,
  requestedProjectId,
  releaseSecondaryStartup,
])

const projectsForSection = useMemo(() => {
  if (!data?.updatedProjects) return []
  const projects = [...data.updatedProjects]
  if (projectIndex >= 0 && projects[projectIndex]) {
    projects[projectIndex] = pinProjectToUrlView(projects[projectIndex], currentView, { legacyAgentAssigneeMatch: false, agentCreatorFilterEnabled, legacyMissingPersonalViewFilters: !defaultFiltersFixEnabled }, true)
  }
  return projects
}, [agentCreatorFilterEnabled, defaultFiltersFixEnabled, data?.updatedProjects, projectIndex, currentView])

const pinnedProject = projectsForSection[projectIndex]
const boardLayoutForRender =
  pinnedProject &&
  surfaceResolutionRef.current?.key !== surfaceInitializationKey
    ? resolveBoardLayoutFromSurface(
        requestedSurface,
        getActiveBoardLayoutPreferenceFromProject(pinnedProject),
        boardLayoutPreference,
      )
    : boardLayout
  return {
  pathname, setShowAiChatInterface, setAiChatExplicitOpenAt, openAiChatByDefault, aiChatAutoOpenSuppressed,
  aiChatPinned, welcomeAiHandledRef, hydratingRef, hydrationRetryAttemptsRef, hydrationRetryToken,
  setHydrationRetryToken, hydrationFailedProjectId, setHydrationFailedProjectId, projectLookupFailed, setProjectLookupFailed,
  projectIndex, projectsForSection, pinnedProject, boardLayoutForRender,
  };
}
