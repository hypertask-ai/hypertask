import { useEffect } from "react";
import { boardSwitchIntentHoldsAddressRepair } from "@/lib/analytics/boardSwitchLatency";
import { getNextRouterAwareHistoryState } from "@/lib/navigation/nextHistoryState";
import { useSetRecoilState } from "@/lib/state";
import { aiChatAutoOpenSuppressedAtom } from "@/store";
import { isBoardPayloadHydrated } from "@/utils/api/Homepage";
import { getViewFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import type { useLandingBoardAccess, useLandingBoardQuery, useLandingBoardSurface } from "./LandingPage";

type useLandingBoardUrlSyncContext =
  Pick<ReturnType<typeof useLandingBoardAccess>, "slugs" | "searchParams" | "surfaceInitializedFor" | "surfaceInitializationKey" | "currentView" | "router"> &
  Pick<ReturnType<typeof useLandingBoardSurface>, "setShowAiChatInterface" | "welcomeAiHandledRef" | "setAiChatExplicitOpenAt" | "pathname" | "projectIndex" | "hydrationFailedProjectId"> &
  Pick<ReturnType<typeof useLandingBoardQuery>, "data" | "dataFetching">;

export function useLandingBoardUrlSync(context: useLandingBoardUrlSyncContext) {
  const {
    slugs, searchParams, surfaceInitializedFor, surfaceInitializationKey, currentView, router,
    setShowAiChatInterface, welcomeAiHandledRef, setAiChatExplicitOpenAt, pathname,
    projectIndex, hydrationFailedProjectId, data, dataFetching,
  } = context;
  const setAiChatAutoOpenSuppressed = useSetRecoilState(aiChatAutoOpenSuppressedAtom)

useEffect(() => {
  if (!searchParams || !slugs || surfaceInitializedFor !== surfaceInitializationKey) return;
  if (window.location.pathname.startsWith("/detail/") && window.history.state?.cachedTaskDetail) return;
  if (boardSwitchIntentHoldsAddressRepair(Number(slugs))) return;
  const currentProject = data?.updatedProjects?.[projectIndex]
  const allViews = currentProject?.project_view?.allViews
  const viewMetadataReady = Boolean(currentProject && Array.isArray(allViews))
  const waitingForBoardHydration = Boolean(
    currentProject &&
    !isBoardPayloadHydrated(currentProject) &&
    hydrationFailedProjectId !== currentProject.id
  )
  if (!currentProject || (!viewMetadataReady && (dataFetching || waitingForBoardHydration))) return;
  const urlId = searchParams.get('id');
  const params = new URLSearchParams(searchParams.toString());
  let shouldReplaceUrl = false;

  if (params.get("welcome_ai") === "1" && !welcomeAiHandledRef.current) {
    welcomeAiHandledRef.current = true;
    setAiChatAutoOpenSuppressed(false);
    setAiChatExplicitOpenAt(Date.now());
    setShowAiChatInterface(true);
  }

  if (params.has("welcome_ai")) {
    params.delete("welcome_ai");
    shouldReplaceUrl = true;
  }

  if (!urlId || urlId === '' || urlId === 'undefined' || urlId === 'null' || urlId !== slugs.toString()) {
    params.set('id', slugs.toString());
    if (currentView) {
      params.set('view', currentView);
    }
    shouldReplaceUrl = true;
  }

  const viewSlug = params.get('view')
  const hasValidViewSlug = viewSlug === "default" || allViews?.some((view) => view.slug === viewSlug)
  if (viewMetadataReady && currentProject && !hasValidViewSlug) {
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

  if (shouldReplaceUrl) {
    const search = params.toString();
    const newUrl = `/project${search ? `?${search}` : ""}`;
    console.log('🔄 Updating URL:', { from: pathname + (searchParams.toString() ? `?${searchParams.toString()}` : ''), to: newUrl, slugs });
    if (pathname === "/project") {
      window.history.replaceState(
        getNextRouterAwareHistoryState(window.history.state),
        "",
        newUrl,
      )
    } else {
      router.replace(newUrl, { scroll: false });
    }
  }
}, [slugs, searchParams, router, pathname, currentView, setShowAiChatInterface, data?.updatedProjects, dataFetching, projectIndex, surfaceInitializedFor, surfaceInitializationKey, hydrationFailedProjectId]);
}
