import { useEffect, useMemo } from "react";
import { buildPreviousBoardCookie, hydrateCachedBoard, type useLandingBoardHydrationContext } from "@/app/[...boardURL]/landingPageHelpers";
import type { useLandingBoardSurface } from "@/app/[...boardURL]/useLandingBoardSurface";
import { useDeferredSubscriptionCheck } from "@/hooks/General/useDeferredSubscriptionCheck";
import { useHydrated } from "@/hooks/General/useHydrated";
import { PROJECTS_ALL_QUERY_KEY } from "@/hooks/Homepage/useGetBoards";
import { discardEarlyBoardBootstrap } from "@/lib/boardBootstrap/earlyBoardBootstrap";
import { setClientCookie } from "@/lib/clientCookies";
import { useRecoilValue } from "@/lib/state";
import type { IProjectsAll } from "@/models/model";
import { keepAiChatClosedAtom } from "@/store";
import { addLastActivityAt } from "@/utils/api/helperFunctions";
import { BOARD_TASKS_KEY, fetchBoardTasks, isBoardPayloadHydrated, isBoardTasksPayload } from "@/utils/api/Homepage";
import { getActiveSortingModeFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";

export function useBoardPayloadHydration({
  data, projectIndex, user, queryClient, pinnedProject, hydratingRef, hydrationRetryAttemptsRef,
  setHydrationFailedProjectId, setHydrationRetryToken, hydrationRetryToken,
}: useLandingBoardHydrationContext) {
  useEffect(() => {
    const proj = data?.updatedProjects?.[projectIndex]
    if (!proj) return
    if (isBoardPayloadHydrated(proj)) {
      discardEarlyBoardBootstrap(user.id, proj.id, "boardTasks")
      delete hydrationRetryAttemptsRef.current[proj.id]
      setHydrationFailedProjectId((failedId) => failedId === proj.id ? null : failedId)
      return
    }
    if (hydratingRef.current === proj.id) return
    hydratingRef.current = proj.id
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    ;(async () => {
      try {
        const warm = queryClient.getQueryData(BOARD_TASKS_KEY(proj.id, user.id))
        if (isBoardTasksPayload(warm)) discardEarlyBoardBootstrap(user.id, proj.id, "boardTasks")
        const boardPayload = isBoardTasksPayload(warm) ? warm : await fetchBoardTasks(proj.id, user.id)
        queryClient.setQueryData(BOARD_TASKS_KEY(proj.id, user.id), boardPayload)
        queryClient.setQueryData<IProjectsAll>(PROJECTS_ALL_QUERY_KEY, (old) => hydrateCachedBoard(old, proj.id, boardPayload))
        delete hydrationRetryAttemptsRef.current[proj.id]
        setHydrationFailedProjectId((failedId) => failedId === proj.id ? null : failedId)
      } catch (e) {
        console.error("Failed to hydrate active board data", e)
        const failedAttempts = (hydrationRetryAttemptsRef.current[proj.id] ?? 0) + 1
        hydrationRetryAttemptsRef.current[proj.id] = failedAttempts
        if (failedAttempts <= 2) {
          retryTimer = setTimeout(() => setHydrationRetryToken((token) => token + 1), 400 * 2 ** (failedAttempts - 1))
        } else {
          setHydrationFailedProjectId(proj.id)
        }
      } finally {
        if (hydratingRef.current === proj.id) hydratingRef.current = null
      }
    })()
    return () => { if (retryTimer) clearTimeout(retryTimer) }
  }, [data?.updatedProjects, hydrationRetryToken, projectIndex, queryClient, user.id])

  const retryBoardHydration = () => {
    const projectId = data?.updatedProjects?.[projectIndex]?.id
    if (typeof projectId !== "number") return
    hydrationRetryAttemptsRef.current[projectId] = 0
    setHydrationFailedProjectId(null)
    setHydrationRetryToken((token) => token + 1)
  }

  const activeSortingMode = useMemo(() => getActiveSortingModeFromProject(pinnedProject), [pinnedProject])
  return { retryBoardHydration, activeSortingMode };
}

type LandingStartupContext = Pick<useLandingBoardHydrationContext, "user" | "slugs" | "data" | "currentView"> &
  Pick<ReturnType<typeof useLandingBoardSurface>, "projectIndex" | "openAiChatByDefault" | "aiChatAutoOpenSuppressed" | "aiChatPinned" | "setShowAiChatInterface"> &
  { isGuest: boolean; isMblForChat: boolean; secondaryStartupEnabled: boolean };

export function useLandingStartupEffects({
  user, slugs, data, currentView, projectIndex, openAiChatByDefault, aiChatAutoOpenSuppressed, aiChatPinned,
  setShowAiChatInterface, isGuest, isMblForChat, secondaryStartupEnabled,
}: LandingStartupContext): void {
  const hydrated = useHydrated();
  const legacyAutoOpenReady = false;
  const chatAutoOpenReady = true;
  const keepAiChatClosed = useRecoilValue(keepAiChatClosedAtom);

useEffect(() => {
  if (
    hydrated && !isMblForChat && legacyAutoOpenReady && chatAutoOpenReady && !keepAiChatClosed &&
    (isGuest || aiChatPinned || (openAiChatByDefault && !aiChatAutoOpenSuppressed))
  ) setShowAiChatInterface(true);
}, [hydrated, legacyAutoOpenReady, chatAutoOpenReady, keepAiChatClosed, slugs, openAiChatByDefault, aiChatAutoOpenSuppressed, aiChatPinned, isMblForChat])

  useEffect(() => {
    console.log("🪵 ~ Project data fetched", !!data)
    if (data?.updatedProjects && data.updatedProjects[projectIndex] && slugs) {
      const cookieValue = buildPreviousBoardCookie(slugs, currentView, data.updatedProjects[projectIndex]);
      setClientCookie("previousBoard", cookieValue, { maxAge: 600 * 60 * 24 * 7, path: "/" });
      console.log('✅ Updated previousBoard cookie:', cookieValue);
    }
  }, [data?.updatedProjects, projectIndex, slugs, currentView]);

  const teamId = data?.updatedProjects[projectIndex]?.teamId
  useDeferredSubscriptionCheck({ teamId: teamId ? Number(teamId) : undefined, enabled: secondaryStartupEnabled && !!teamId, delay: 1500 });

  useEffect(() => {
    if (!secondaryStartupEnabled) return;
    addLastActivityAt(undefined, user?.id);
  }, [secondaryStartupEnabled, user?.id])
}
