import { completeBoardReadinessTrace, emitBoardReadinessAfterPaint, markBoardReadinessPhase } from "@/lib/analytics/boardReadinessPhases";
import { resolveBoardSwitchIntent } from "@/lib/analytics/boardSwitchLatency";
import type { ProjectId } from "@/lib/ids";
import type { IProject } from "@/models/model";
import { getActiveBoardLayoutPreferenceFromProject, resolveBoardLayoutFromSurface } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { SectionCompProps } from "./LandingPageSection";
import type { BoardRenderSnapshot, useCommittedBoardReadinessTrace } from "./LandingPageShared";
import type { useLandingBoardHydrationContext } from "./landingPageHelpers";
import type { useLandingSectionState } from "./useLandingSectionState";

export function useLandingSurfaceReconciliation({
  pinnedProject, data, surfaceResolutionRef, lastObservedBoardLayoutRef, boardLayout,
  pendingProgrammaticSurfaceRef, surfaceInitializationKey, userSurfaceChangeVersionRef,
  requestedSurface, boardLayoutPreference, setBoardLayout, setSurfaceInitializedFor,
}: useLandingBoardHydrationContext) {
  useEffect(() => {
    if (!pinnedProject) return
    const origin = data?.dataOrigin === "indexeddb" ? "indexeddb" : "network"
    const previous = surfaceResolutionRef.current
    const layoutChanged = lastObservedBoardLayoutRef.current !== boardLayout
    if (pendingProgrammaticSurfaceRef.current === boardLayout) {
      pendingProgrammaticSurfaceRef.current = null
    } else if (layoutChanged && previous?.key === surfaceInitializationKey) {
      userSurfaceChangeVersionRef.current += 1
      pendingProgrammaticSurfaceRef.current = null
    }
    lastObservedBoardLayoutRef.current = boardLayout
    const resolvedLayout = resolveBoardLayoutFromSurface(
      requestedSurface,
      getActiveBoardLayoutPreferenceFromProject(pinnedProject),
      boardLayoutPreference,
    )
    if (!previous || previous.key !== surfaceInitializationKey) {
      surfaceResolutionRef.current = {
        key: surfaceInitializationKey,
        origin,
        appliedLayout: resolvedLayout,
        userChangeVersionAtApply: userSurfaceChangeVersionRef.current,
      }
      pendingProgrammaticSurfaceRef.current = resolvedLayout
      setBoardLayout(resolvedLayout)
      setSurfaceInitializedFor(surfaceInitializationKey)
      return
    }

    if (previous.origin === "indexeddb" && origin === "network") {
      const userChangedSurface =
        userSurfaceChangeVersionRef.current > previous.userChangeVersionAtApply
      const reconciledLayout = userChangedSurface ? boardLayout : resolvedLayout
      surfaceResolutionRef.current = {
        key: surfaceInitializationKey,
        origin: "network",
        appliedLayout: reconciledLayout,
        userChangeVersionAtApply: userSurfaceChangeVersionRef.current,
      }
      if (!userChangedSurface && boardLayout !== resolvedLayout) {
        pendingProgrammaticSurfaceRef.current = resolvedLayout
        setBoardLayout(resolvedLayout)
      }
    }
  }, [
    boardLayout,
    boardLayoutPreference,
    data?.dataOrigin,
    pinnedProject,
    requestedSurface,
    setBoardLayout,
    surfaceInitializationKey,
  ])
}

export function useMissingBoardRetry({
  dataFetching, data, projectIndex, slugs, refetchProjects, setProjectLookupFailed, router,
}: useLandingBoardHydrationContext) {
  const retryCountRef = useRef(0)
  const MAX_RETRIES = 3

  useEffect(() => {
    if (!dataFetching && data?.updatedProjects && projectIndex === -1 && slugs) {
      if (retryCountRef.current < MAX_RETRIES) {
        retryCountRef.current += 1
        console.log(`⚠️ Project not found in list, retrying fetch... (attempt ${retryCountRef.current}/${MAX_RETRIES})`, { slugs, projectCount: data.updatedProjects.length })
        const retryTimer = setTimeout(() => {
          refetchProjects()
        }, 1000)
        return () => clearTimeout(retryTimer)
      } else {
        console.error(`❌ Project not found after ${MAX_RETRIES} retries. Redirecting to homepage.`, { slugs })
        retryCountRef.current = 0
        setProjectLookupFailed(true)
        router.push('/')
      }
    } else if (projectIndex >= 0) {
      retryCountRef.current = 0
    }
    return undefined
  }, [dataFetching, data?.updatedProjects, projectIndex, slugs, refetchProjects, router])
}

export function useReadyBoardRender({
  accountId, projects, projectIndex, activeSortingMode, boardLayout, readinessSource,
  readinessRouteEntryId, readyProject, boardDataReady,
}: Omit<BoardRenderSnapshot, "readinessProjectId"> & {
  readyProject: IProject | undefined;
  boardDataReady: boolean;
}) {
  return useMemo<BoardRenderSnapshot | null>(
    () =>
      boardDataReady && readyProject
        ? {
            accountId, projects, projectIndex, activeSortingMode, boardLayout, readinessSource,
            readinessProjectId: readyProject.id as ProjectId,
            readinessRouteEntryId,
          }
        : null,
    [
      accountId, projects, projectIndex, activeSortingMode, boardLayout, readinessSource,
      readinessRouteEntryId, readyProject, boardDataReady,
    ],
  )
}

export function useCommittedBoardRender(
  readyBoardRender: BoardRenderSnapshot | null,
  accountId: number,
  canKeepCommitted: boolean,
) {
  const committedBoardRenderRef = useRef<BoardRenderSnapshot | null>(null)
  useLayoutEffect(() => {
    if (readyBoardRender) committedBoardRenderRef.current = readyBoardRender
  }, [readyBoardRender])
  const committedBoardRender = committedBoardRenderRef.current
  return readyBoardRender ??
    (committedBoardRender?.accountId === accountId && canKeepCommitted ? committedBoardRender : null)
}

export function useLandingSectionReadiness(context: Pick<SectionCompProps & ReturnType<typeof useLandingSectionState> & { boardReadinessTraceScope: ReturnType<typeof useCommittedBoardReadinessTrace> }, "boardReadinessTraceScope" | "_currentProject" | "_allProjects" | "_projectIndex" | "readinessCompletionRef" | "readinessFrameRef" | "readinessPaintFrameRef" | "markBoardUsable" | "releaseSecondaryStartup" | "readinessEntryKey">) {
  const {
  boardReadinessTraceScope, _currentProject, _allProjects, _projectIndex, readinessCompletionRef,
  readinessFrameRef, readinessPaintFrameRef, markBoardUsable, releaseSecondaryStartup, readinessEntryKey,
  } = context;

useLayoutEffect(() => {
  if (!boardReadinessTraceScope) return;
  if (_currentProject?.id !== _allProjects[_projectIndex]?.id) return;
  const readinessCompletion = readinessCompletionRef.current;
  markBoardReadinessPhase("firstBoardCommit", boardReadinessTraceScope);
  readinessFrameRef.current = window.requestAnimationFrame(() => {
    readinessPaintFrameRef.current = window.requestAnimationFrame(() => {
      emitBoardReadinessAfterPaint(
        readinessCompletion,
        boardReadinessTraceScope,
      );
      resolveBoardSwitchIntent(readinessCompletion);
      completeBoardReadinessTrace(
        readinessCompletion,
        boardReadinessTraceScope,
      );
      markBoardUsable();
      releaseSecondaryStartup();
    });
  });

  return () => {
    if (readinessFrameRef.current !== null) {
      window.cancelAnimationFrame(readinessFrameRef.current);
    }
    if (readinessPaintFrameRef.current !== null) {
      window.cancelAnimationFrame(readinessPaintFrameRef.current);
    }
  };
}, [
  boardReadinessTraceScope,
  markBoardUsable,
  readinessEntryKey,
  releaseSecondaryStartup,
]);
}
