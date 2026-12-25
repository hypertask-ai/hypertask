import { BoardCardDataProvider } from "../KanbanTaskComponents/BoardCardData";
import dynamic from "next/dynamic";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG } from "@/lib/flags/definitions/htpr-9936-defer-startup-banners-modals";
import { updateSection as writeSection } from "@/lib/api/typedClient";

import React, { useCallback, useContext, useMemo, useRef, useState } from "react";
import { useRecoilValue } from "@/lib/state";
import { useStore } from "jotai";
import Section, { LARGE_BOARD_PROGRESSIVE_RENDER_THRESHOLD } from "../KanbanSectionComponents/section";
const HypertasksCommands = React.lazy(() => import("../../../commands"));
import {
  activeBuiltinViewsAtom,
  activeItemAtom,
  showCommandsAtom,
  appShellRailAtom,
  kanbanRunningOnlyAtom,
  boardSearchAtom,
} from "../../../../store";

import { IProject, ISection, IUser, ITaskLabel, ITask } from "@/models/model";
import { useUndoContext } from "@/hooks/General/useUndo";
import { useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { notifyError } from "@/lib/errors/userError";
import globalAPIHandlers from "@/utils/api/global";
import { reconcileActiveBoardTasks } from "@/lib/boardSync/reconcileActiveBoardQuery";
import { refreshTaskDetailReadAfterWrite } from "@/lib/taskDetailReads";
import useGlobalFocusHandler from "@/hooks/Inbox/useGlobalFocusHandler";
import UpdateKanban from "@/hooks/MultiPages/useUpdateTaskInBoards";
import {
  DragDropContext,
  Draggable,
  Droppable,
  type DropResult,
  useKeyboardSensor,
  useMouseSensor,
} from "@hello-pangea/dnd";
import useHandleKeyDownOperations from "@/hooks/Homepage/useHandleKeyDownOperations";
import { useKanbanModalStatesContext } from "@/lib/contexts/Kanban/KanbanContainer/KanbanModalContext";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import useSubTask from "@/hooks/SubTask/useSubTask";
import { TBoardSortingViewMode } from "@/models/Views/model";
import { useConnectAgentOverlay } from "@/hooks/useConnectAgentOverlay";
import { HTPR_10417_SIDEBAR_ONBOARDING_FLAG } from "@/lib/flags/definitions/htpr-10417-sidebar-onboarding";
import { HTPR_10662_FINISHED_FIRST_CARDS_FLAG } from "@/lib/flags/definitions/htpr-10662-finished-first-cards";
import FirstTaskPointer from "../KanbanSectionComponents/FirstTaskPointer";
import { detectEmptyBoardState } from "@/utils/helperFunctions/Views/BoardEmptyStateHelper";
import { getAppliedSearchedTasks } from "@/utils/helperFunctions/Views/SearchFilterHelperFunction";
import { useGetArchivedTasksOnBoard } from "@/hooks/Homepage/useGetArchivedTasksOnBoard";
import { useShowArchivedOnBoard } from "@/hooks/Homepage/useShowArchivedOnBoard";
import { useBoardRealtime } from "@/hooks/realtime/useBoardRealtime";
import { postJson } from "@/lib/httpClient";
import useKanbanViews from "@/hooks/Homepage/Views/useKanbanViews";
import useRevealFocusOnViewSwitch from "@/hooks/Homepage/Views/useRevealFocusOnViewSwitch";
import { getActiveBoardViewId } from "@/lib/constants/builtinViews";
import { getActiveFiltersFromProject, getActiveColumnsViewFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import {
  applyVisibleSectionOrder,
  getSectionId,
  reorderSectionsWithRank,
} from "@/utils/helperFunctions/Views/ColumnReorderHelper";
import globalConstants from "@/lib/constants";
import { useBoardRunningTimers } from "@/hooks/Task Detail/useTimeTracking";
import { useGetAllMembersForAssign } from "@/hooks/MultiPages/useGetMembersForAssignees";
import { useBoardStartup } from "@/lib/contexts/boardStartupContext";
import { reservedColumnTracks } from "@/lib/boardStartup/columnTracks";
import { KanbanBulkSelectionProvider, useKanbanBulkSelection } from "@/lib/contexts/Kanban/BulkSelectionContext";
import { selectBoardMembers, selectBulkSelectionItems, useArchiveNotification, useTaskFieldUpdates, useUpdateParentTask } from "./useKanbanHomepageActions";
import { useHiddenSectionIndexes, useHomepageSecondaryActions } from "./useHomepageSecondaryActions";
import { useBoardScrollRestore } from "@/hooks/Kanban/useBoardScrollRestore";
import { useMobileBoardZoom } from "@/hooks/Kanban/useMobileBoardZoom";
import { useLongPressTouchSensor } from "@/hooks/Kanban/useLongPressTouchSensor";
import { useBoardEdgeAutoScroll } from "@/hooks/Kanban/useBoardEdgeAutoScroll";
import { BOARD_OVERVIEW_SCALE } from "@/hooks/Kanban/mobileBoardGestures";

const ConfirmTaskDelete = dynamic(() => import("@/components/Modals/confirmDeleteModals/confirmtTaskDelete"), { ssr: false });
const BoardEmptyState = dynamic(() => import("./BoardEmptyState"), { ssr: false });
const ConnectAgentOverlay = dynamic(() => import("@/components/PageComponents/Onboarding/ConnectAgentOverlay").then((module) => module.ConnectAgentOverlay), { ssr: false });
const KanbanBulkActionBar = dynamic(() => import("./KanbanBulkActionBar"), { ssr: false });
const BoardBulkActionBar = ({ defer }: { defer: boolean }) => {
  const { selectedCount } = useKanbanBulkSelection();
  if (defer && selectedCount === 0) return null;
  return <KanbanBulkActionBar />;
};

const BOARD_SENSORS = [
  useMouseSensor,
  useKeyboardSensor,
  useLongPressTouchSensor,
];

const HomePage = ({
  currentUser,
  _currentProject,
  handleBoardChange,
  _sections,
  filteredSections,
  _activeSortingMode,
  inlineConnectCard,

}:
  {
    currentUser: IUser,
    _currentProject: IProject,
    handleBoardChange: (index: number, sectionsFromCallback: ISection[]) => void,
    _sections: ISection[],
    filteredSections: ISection[],
    _activeSortingMode: TBoardSortingViewMode,
    inlineConnectCard?: React.ReactNode,
  }

) => {
  const { secondaryStartupEnabled } = useBoardStartup();
  const archiveFocusOrder = true;
  const store = useStore();
  const activeBuiltinViews = useRecoilValue(activeBuiltinViewsAtom);
  const getFocusedTaskId = useCallback(
    () => store.get(activeItemAtom),
    [store],
  );
  useRevealFocusOnViewSwitch({
    projectId: _currentProject.id,
    viewId: getActiveBoardViewId(_currentProject, activeBuiltinViews),
    getFocusedTaskId,
  });
  const { sections, setSections, sectionsToDisplay, setSectionsToDisplay, lastgClick, onDragEndHandler, spaceship } = useHandleKeyDownOperations({ initialSections: _sections, handleBoardChange, filteredSections })
  const { keyword: searchKeyword, projectId: searchProjectId } =
    useRecoilValue(boardSearchAtom);
  const runningOnly = useRecoilValue(kanbanRunningOnlyAtom);
  const { timers: runningTimers, timerDataReady } = useBoardRunningTimers(
    _currentProject.id,
    { enabled: secondaryStartupEnabled },
  );
  const { data: membersAndOwner } = useGetAllMembersForAssign(
    ["blocked-by-person-filter", _currentProject.id],
    _currentProject.id,
    undefined,
    { enabled: secondaryStartupEnabled },
  );
  const membersById = useMemo(() => selectBoardMembers(membersAndOwner), [membersAndOwner]);
  const [pendingBulkArchiveIds, setPendingBulkArchiveIds] = useState<Set<number>>(
    () => new Set(),
  );
  const displaySections = useMemo(() => {
    const kw = searchProjectId === _currentProject.id ? searchKeyword.trim() : "";
    const searchedSections = kw
      ? getAppliedSearchedTasks(sectionsToDisplay, kw)
      : sectionsToDisplay;

    const pendingFiltered = searchedSections.map((section) => ({
      ...section,
      items: (section.items ?? []).filter((task) => !pendingBulkArchiveIds.has(task.id)),
    }));
    if (
      !runningOnly ||
      !_currentProject.timeTrackingEnabled ||
      !timerDataReady
    ) {
      return pendingFiltered;
    }

    return pendingFiltered.map((section) => ({
      ...section,
      items: (section.items ?? []).filter((task) => runningTimers.has(task.id)),
    }));
  }, [
    _currentProject.id,
    _currentProject.timeTrackingEnabled,
    runningOnly,
    runningTimers,
    timerDataReady,
    sectionsToDisplay,
    searchKeyword,
    searchProjectId,
    pendingBulkArchiveIds,
  ]);
  const hiddenSectionIndexes = useHiddenSectionIndexes({
    displaySections, searchKeyword, searchProjectId,
    projectId: _currentProject.id,
    timeTrackingEnabled: _currentProject.timeTrackingEnabled,
    runningOnly, timerDataReady,
  });
  const visibleSectionCount = displaySections.length - hiddenSectionIndexes.size;
  const mobileBoardOverviewWidth =
    visibleSectionCount * 300 + Math.max(0, visibleSectionCount - 1) * 12;
  const bulkSelectionItems = useMemo(() => selectBulkSelectionItems(displaySections), [displaySections]);
  const { performActionAndStoreUndoData, undoAction } = useUndoContext();
  const { updateTaskInCache, removeFromListWithStatus, mutationHandler, getProjectIdxAndAllData, updateActiveItemAndItemInView, deleteTodo: registerArchiveUndo } = UpdateKanban();
  const {
    showDeleteTaskModal,
    toggleDeleteModal,
    taskInfo,
    tasksToDelete,
  } = useKanbanModalStatesContext();
  const { archiveNotificationGetter } = useGlobalFocusHandler()
  const { currentSetting } = useSubTask()
  const queryClient = useQueryClient();
  const { setBoardColumnsViewAPI } = useKanbanViews(_currentProject);
  useBoardRealtime(_currentProject?.id, {
    accountId: currentUser.id,
  });
  const [loading, setLoading] = useState<boolean>(false)
  const [renderAllTasks, setRenderAllTasks] = useState(false);

  const showCommands = useRecoilValue(showCommandsAtom);
  const showArchivedOnBoard = useShowArchivedOnBoard(_currentProject);
  const _mbl = useContext(MobileViewContext);
  const boardZoomedOut = useMobileBoardZoom(_mbl, _currentProject.id);
  const mobileBoardZoomedOut = _mbl && boardZoomedOut;
  const appShellRailOn = useRecoilValue(appShellRailAtom) && !_mbl;
  const progressiveRendering = useMemo(
    () =>
      displaySections.reduce(
        (taskCount, section) => taskCount + (section.items?.length ?? 0),
        0,
      ) >= LARGE_BOARD_PROGRESSIVE_RENDER_THRESHOLD,
    [displaySections],
  );
  const latestRef = useRef({
    currentUser,
    _currentProject,
    _sections,
    archiveFocusOrder,
    sections,
    displaySections,
    updateTaskInCache,
    removeFromListWithStatus,
    mutationHandler,
    getProjectIdxAndAllData,
    updateActiveItemAndItemInView,
    archiveNotificationGetter,
    undoAction,
    queryClient,
  });
  latestRef.current = {
    currentUser,
    _currentProject,
    _sections,
    archiveFocusOrder,
    sections,
    displaySections,
    updateTaskInCache,
    removeFromListWithStatus,
    mutationHandler,
    getProjectIdxAndAllData,
    updateActiveItemAndItemInView,
    archiveNotificationGetter,
    undoAction,
    queryClient,
  };
  const spaceshipRef = useRef(spaceship);
  spaceshipRef.current = spaceship;
  const moveItemUp = useCallback(
    (sectionId: number, itemId: number) => spaceshipRef.current.shift.up(sectionId, itemId),
    []
  );
  const moveItemDown = useCallback(
    (sectionId: number, itemId: number) => spaceshipRef.current.shift.down(sectionId, itemId),
    []
  );
  const moveItemLeft = useCallback(
    (sectionId: number, itemId: number) => spaceshipRef.current.shift.left(sectionId, itemId),
    []
  );
  const moveItemRight = useCallback(
    (sectionId: number, itemId: number) => spaceshipRef.current.shift.right(sectionId, itemId),
    []
  );
  const handleColumnDragEnd = useCallback(async (result: DropResult) => {
    if (
      !result.destination ||
      result.source.index === result.destination.index
    ) return;

    try {
      const activeColumns = getActiveColumnsViewFromProject(_currentProject);
      const visibleSections = displaySections.map((section) => ({
        ...section,
        ranking: activeColumns.find(
          (column) => getSectionId(column) === getSectionId(section)
        )?.ranking,
      }));
      const { reorderedSections, updatedSection, ranking } =
        reorderSectionsWithRank(
          visibleSections,
          result.source.index,
          result.destination.index
        );
      const updatedSectionId = getSectionId(updatedSection);
      if (updatedSectionId === undefined) return;

      const reorderLocalSections = (currentSections: ISection[]) => {
        const currentById = new Map(
          currentSections.map((section) => [getSectionId(section), section])
        );
        const reorderedCurrentSections = reorderedSections.map((section) => ({
          ...currentById.get(getSectionId(section))!,
          ranking: section.ranking,
        }));
        return applyVisibleSectionOrder(currentSections, reorderedCurrentSections);
      };

      setSections(reorderLocalSections);
      setSectionsToDisplay(reorderLocalSections);

      const reorderedVisibleColumns = reorderedSections.map((section) => {
        const activeColumn = activeColumns.find(
          (column) => getSectionId(column) === getSectionId(section)
        );
        return getSectionId(section) === updatedSectionId
          ? { ...(activeColumn ?? section), ranking }
          : activeColumn ?? section;
      });
      const updatedColumns = applyVisibleSectionOrder(
        activeColumns,
        reorderedVisibleColumns
      );
      queryClient.setQueryData(
        [
          globalConstants.GetAllManageColumnsPrefixKey,
          _currentProject.id,
          currentUser.id,
        ],
        updatedColumns
      );
      try {
        await writeSection({
          userId: currentUser.id,
          sectionId: updatedSectionId,
          newSection: { ranking },
        });
        setBoardColumnsViewAPI(_currentProject, updatedColumns);
      } catch (persistError) {
        console.log("🚀 ~ handleColumnDragEnd ~ persist failed:", persistError);
        notifyError(persistError, { action: "save-column-order", fallback: "Column order could not be saved" });
      }
    } catch (error) {
      console.log("🚀 ~ handleColumnDragEnd ~ error:", error);
    }
  }, [
    _currentProject,
    currentUser.id,
    displaySections,
    queryClient,
    setBoardColumnsViewAPI,
    setSections,
    setSectionsToDisplay,
  ]);

  const updateParentTask = useUpdateParentTask(latestRef);

  const markAsDone = useCallback(async (
    section: string,
    itemId: number,
    parentTask?: ITask,
  ) => {
    const {
      _sections,
      displaySections,
      archiveFocusOrder,
      sections,
      _currentProject,
      removeFromListWithStatus,
    } = latestRef.current;
    const now = new Date().getTime();

    const sectionIndex = _sections.findIndex(
      (sec) => sec.section_title === section
    );
    if (parentTask) {
      updateParentTask(parentTask, itemId, 'Archive')
    }
    await removeFromListWithStatus(
      sections[sectionIndex].sectionId,
      _currentProject.id,
      itemId,
      'Archive',
      undefined,
      archiveFocusOrder ? { focusSections: displaySections } : undefined,
    )
  }, [lastgClick, updateParentTask]);

  const deleteTaskHandler = async(response: boolean) =>{
    if (!response) {
      toggleDeleteModal(false)
      setLoading(false)
      return
    }
    if(!taskInfo || !tasksToDelete) return
    console.log("🚀 ~ deleteTaskHandler ~ tasksToDelete:", tasksToDelete)
    setLoading(true)
    try {
      await deleteItem(taskInfo?.section, taskInfo?.id, taskInfo?.parentTask, tasksToDelete)
      toggleDeleteModal(false)
    } catch (error) {
      notifyError(error, { action: "delete-task", fallback: "Unable to delete task" })
    } finally {
      setLoading(false)
    }
  }

  const deleteItem = async (
    section: string,
    itemId: number,
    parentTask?: ITask,
    tasksToDelete?: number[],
  ) => {
    console.log("🚀 ~ tasksToDelete:", tasksToDelete)
    const sectionIndex = _sections.findIndex(
      (sec) => sec.section_title === section
    );
    if (parentTask) updateParentTask(parentTask, itemId, 'Deleted')
    
    await removeFromListWithStatus(sections[sectionIndex].sectionId, _currentProject.id, itemId, 'Deleted', tasksToDelete)
  };

  const { updatePriority, updateEstimate, updateDueDate } = useTaskFieldUpdates({
    _currentProject,
    queryClient,
    updateTaskInCache,
  });

  const updateAssignees = useCallback(async (sectionId: number, itemId: number, assignees: any) => {
    const {
      currentUser,
      _currentProject,
      updateTaskInCache,
    } = latestRef.current;
    await globalAPIHandlers.archiveTaskNotification(itemId, currentUser.id)
    const taskToReturn = { assignees: assignees }
    updateTaskInCache(taskToReturn, itemId, _currentProject.id, sectionId, _currentProject)

  }, [])


  async function deleteTodo(displayText: string, dataBeforeDeletion: any) {
    performActionAndStoreUndoData(dataBeforeDeletion, displayText, undoHandler);
  }

  const undoHandler = async (data: any, toastId: string) => {
    if (Array.isArray(data.taskIds)) return data.undoHandler(data, data.toastId);
    await undoAction("UNDO_REMOVE", data)
    toast.dismiss(toastId);
    queryClient.refetchQueries({ queryKey: ["projectsAll"] })


  }

  const undoInboxArchive = useCallback(async (dataBeforeDeletion: any) => {
    latestRef.current.archiveNotificationGetter(dataBeforeDeletion, "Notification", null)
  }, [])

  const archiveNotification = useArchiveNotification(store, latestRef, undoInboxArchive);

  const updateLabels = async (taskLabels: ITaskLabel[], sectionId: number, itemId: number) => {
    const taskToReturn = { taskLabels: taskLabels }
    updateTaskInCache(taskToReturn, itemId, _currentProject.id, sectionId, _currentProject)

  }

  const getBulkSourceSectionId = useCallback(
    (task: ITask) =>
      task.sectionId ??
      sections.find((section) =>
        section.items?.some((item) => item.id === task.id),
      )?.sectionId,
    [sections],
  );

  const archiveTaskForBulk = useCallback(
    async (task: ITask, suppressUndo = false) => {
      const sourceSectionId = getBulkSourceSectionId(task);
      if (sourceSectionId == null) throw new Error("Task column is unavailable");
      return await removeFromListWithStatus(
        sourceSectionId,
        _currentProject.id,
        task.id,
        "Archive",
        undefined,
        { suppressUndo },
      );
    },
    [
      _currentProject.id,
      getBulkSourceSectionId,
      removeFromListWithStatus,
    ],
  );

  const archiveSelectedBatchForBulk = useCallback(
    async (tasks: ITask[]) => {
      const pendingIds = new Set(tasks.map((task) => task.id));
      const tasksBySection = new Map<number, number[]>();
      for (const task of tasks) {
        const sourceSectionId = getBulkSourceSectionId(task);
        if (sourceSectionId == null) throw new Error("Task column is unavailable");
        const taskIds = tasksBySection.get(sourceSectionId) ?? [];
        taskIds.push(task.id);
        tasksBySection.set(sourceSectionId, taskIds);
      }
      setPendingBulkArchiveIds((current) => new Set([...current, ...pendingIds]));

      for (const [sectionId, taskIds] of tasksBySection) {
        await removeFromListWithStatus(
          sectionId,
          _currentProject.id,
          taskIds[0],
          "Archive",
          taskIds,
          { suppressUndo: true, optimisticOnly: true },
        );
      }

      const failures: ITask[] = [];
      const successes: ITask[] = [];
      try {
        const data = await postJson<{ archivedIds: number[] }>("/api/tasks/bulk-archive", {
          ids: tasks.map((task) => task.id), projectId: _currentProject.id,
        });
        const archivedIds = new Set(data.archivedIds);
        for (const task of tasks) (archivedIds.has(task.id) ? successes : failures).push(task);
      } catch (error) {
        console.error("Kanban bulk archive failed", error);
        failures.push(...tasks);
      }

      if (currentUser?.id) {
        for (const task of successes) {
          refreshTaskDetailReadAfterWrite(queryClient, currentUser.id, task.id, {
            status: "Archive",
          });
        }
      }

      if (successes.length > 0) {
        registerArchiveUndo(
          `Undo archive of ${successes.length} tasks`,
          {
            taskIds: successes.map((task) => task.id),
            projectId: _currentProject.id,
          },
        );
      }

      try {
        if (currentUser?.id) {
          await reconcileActiveBoardTasks(
            queryClient,
            _currentProject.id,
            currentUser.id,
          );
        }
        return failures;
      } finally {
        setPendingBulkArchiveIds((current) => {
          const next = new Set(current);
          for (const id of pendingIds) next.delete(id);
          return next;
        });
      }
    },
    [
      _currentProject.id,
      currentUser.id,
      getBulkSourceSectionId,
      queryClient,
      registerArchiveUndo,
      removeFromListWithStatus,
    ],
  );

  const {
    moveTaskForBulk, assignTaskForBulk, labelTaskForBulk, createContextOptionsForHTC,
    handleDragStart,
  } = useHomepageSecondaryActions({
    currentProject: _currentProject, getBulkSourceSectionId, updateTaskInCache,
    sectionsToDisplay, showArchivedOnBoard, store, mobileView: _mbl, boardZoomedOut,
  });

  const { stop: stopEdgeAutoScroll } = useBoardEdgeAutoScroll();
  const handleDragEnd = useCallback(
    (result: DropResult) => {
      stopEdgeAutoScroll();
      setRenderAllTasks(false);
      if (result.type === "COLUMN") {
        handleColumnDragEnd(result);
        return;
      }
      onDragEndHandler(result);
    },
    [handleColumnDragEnd, onDragEndHandler, stopEdgeAutoScroll],
  );

  const handleBeforeCapture = useCallback(
    ({ draggableId }: { draggableId: string }) => {
      if (progressiveRendering && draggableId.startsWith("task-")) setRenderAllTasks(true);
    },
    [progressiveRendering, setRenderAllTasks],
  );

  const tasksHydrated = Array.isArray(_currentProject?.tasks)
  useBoardScrollRestore(_mbl, tasksHydrated);
  const isEmptyBoard = tasksHydrated && sectionsToDisplay.length === 0

  const emptyStateDetection = isEmptyBoard
    ? detectEmptyBoardState(_sections, filteredSections, _currentProject)
    : null;

  const connectOverlay = useConnectAgentOverlay(_currentProject.id, currentUser.id);
  const deferStartupBannersModals = useFlag(HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG);
  const sidebarOnboardingEnabled = useFlag(HTPR_10417_SIDEBAR_ONBOARDING_FLAG);
  const reservesColumns = useFlag(HTPR_10662_FINISHED_FIRST_CARDS_FLAG);
  const connectOverlayHidesPointer = sidebarOnboardingEnabled ? connectOverlay.open : connectOverlay.blocked;
  const pointerTaskIds = useMemo(() => {
    if ((_currentProject.tasks?.length ?? 0) > 1) return null;
    const ids = new Set((_currentProject.tasks ?? []).map((task) => task.id));
    for (const section of sections) {
      if ((section.items?.length ?? 0) > 1) return null;
      for (const task of section.items ?? []) {
        ids.add(task.id);
        if (ids.size > 1) return null;
      }
    }
    return Array.from(ids);
  }, [_currentProject.tasks, sections]);
  const pointerFiltered = Boolean(
    getActiveFiltersFromProject(_currentProject).addedFilters?.length ||
    (searchProjectId === _currentProject.id && searchKeyword.trim()) ||
    runningOnly ||
    getActiveBoardViewId(_currentProject, activeBuiltinViews)?.startsWith("builtin:")
  );

  const overlaySectionId = connectOverlay.sectionId;
  const connectOverlayActive = connectOverlay.open && !!overlaySectionId && tasksHydrated && secondaryStartupEnabled &&
    Number(_currentProject.ownerId) === currentUser.id && !pointerFiltered && pointerTaskIds !== null &&
    displaySections?.some((section, index) => (section.sectionId ?? section.id) === overlaySectionId && !hiddenSectionIndexes.has(index)) === true;

  const renderSections = (archivedTasks?: ITask[]) =>
    displaySections && displaySections.map((sec, index) => (
              <Draggable
                key={`section-${sec.sectionId ?? index}`}
                draggableId={`column-${sec.sectionId ?? sec.id}`}
                index={index}
                isDragDisabled={hiddenSectionIndexes.size > 0 || mobileBoardZoomedOut}
              >
              {(provided) => (<Section
                archiveNotification={archiveNotification}
                updateAssignees={updateAssignees}
                moveItemUp={moveItemUp}
                moveItemDown={moveItemDown}
                moveItemLeft={moveItemLeft}
                moveItemRight={moveItemRight}
                markAsDone={markAsDone}
                index={index}
                section={sec}
                hiddenBySearch={hiddenSectionIndexes.has(index)}
                draggableProps={provided.draggableProps}
                dragHandleProps={provided.dragHandleProps}
                draggableInnerRef={provided.innerRef}
                currentSetting={currentSetting}
                activeSortingMode={_activeSortingMode}
                archivedTasks={archivedTasks}
                showArchivedOnBoard={showArchivedOnBoard}
                membersById={membersById}
                progressiveRendering={progressiveRendering}
                renderAllTasks={renderAllTasks}
                dragDisabled={mobileBoardZoomedOut}
                project={_currentProject}
                firstTaskPointer={
                  <FirstTaskPointer
                    projectId={_currentProject.id}
                    sectionId={sec.sectionId ?? sec.id!}
                    sectionIndex={index}
                    taskIds={pointerTaskIds}
                    ready={tasksHydrated && secondaryStartupEnabled}
                    writable={Number(_currentProject.ownerId) === currentUser.id}
                    filtered={pointerFiltered || hiddenSectionIndexes.has(index) || connectOverlayHidesPointer}
                  />
                }
              />)}
              </Draggable>
            ));


  const board = (
    <KanbanBulkSelectionProvider
      items={bulkSelectionItems}
      onArchiveTask={archiveTaskForBulk}
      onArchiveSelectedBatch={
        archiveSelectedBatchForBulk
      }
      onArchiveUndo={(tasks) => registerArchiveUndo(
        `Undo archive of ${tasks.length} tasks`,
        { taskIds: tasks.map((task) => task.id), projectId: _currentProject.id },
      )}
      onMoveTask={moveTaskForBulk}
      onAssignTask={assignTaskForBulk}
      onLabelTask={labelTaskForBulk}
    >
      <>
      {!connectOverlayActive && inlineConnectCard}
      <span
        data-board-id={_currentProject.id}
        data-board-tasks-hydrated={tasksHydrated ? "true" : "false"}
        hidden
      />
      <DragDropContext
        enableDefaultSensors={false}
        sensors={BOARD_SENSORS}
        onBeforeCapture={handleBeforeCapture}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        {isEmptyBoard && emptyStateDetection ? (
          <BoardEmptyState detection={emptyStateDetection} />
        ) : (
          <Droppable
            droppableId="board-columns"
            direction="horizontal"
            type="COLUMN"
          >
          {(provided) => <div
            ref={provided.innerRef}
            {...provided.droppableProps}
            id="sectionsContainer"
            style={mobileBoardZoomedOut ? {
              zoom: BOARD_OVERVIEW_SCALE,
              alignSelf: "flex-start",
              width: mobileBoardOverviewWidth,
              maxWidth: "none",
              height: `${100 / BOARD_OVERVIEW_SCALE}%`,
              maxHeight: `${100 / BOARD_OVERVIEW_SCALE}%`,
            } : reservesColumns && !_mbl ? {
              gridTemplateColumns: reservedColumnTracks(visibleSectionCount, appShellRailOn),
            } : undefined}
            className={`
              ${_mbl ?
                "flex gap-[12px] max-w-[98%] min-w-[90%]"
                : `gap-[16px] w-[97%] scrollbar-none mx-auto grid grid-flow-col ${appShellRailOn ? "auto-cols-[minmax(280px,535px)]" : "auto-cols-[minmax(322px,535px)]"} ${sectionsToDisplay && sectionsToDisplay.length===3 ? '[justify-content:safe_center]' : 'justify-start'}`
              } sectionsContainer
              `}
          >
          {showArchivedOnBoard ? (
            <ArchivedTasksOnBoard projectId={_currentProject.id}>
              {renderSections}
            </ArchivedTasksOnBoard>
          ) : (
            renderSections()
          )}
          {provided.placeholder}
          </div>}
          </Droppable>
        )}
      </DragDropContext>
      <BoardBulkActionBar defer={deferStartupBannersModals} />
      {showCommands.show && (
        <React.Suspense fallback={null}>
          <HypertasksCommands contextOptions={createContextOptionsForHTC()} />
        </React.Suspense>
      )}
      {connectOverlayActive && (sidebarOnboardingEnabled ? null : (
          <ConnectAgentOverlay key={`${currentUser.id}:${_currentProject.id}`} sectionId={overlaySectionId} onClose={connectOverlay.close} />
        ))}
      {showDeleteTaskModal && tasksToDelete && <ConfirmTaskDelete confirmDelete={deleteTaskHandler} content={`Clicking confirm will delete this task${tasksToDelete?.length>1?' and its associated sub-tasks':''}! Task can be recovered within 30 days.`} loading={loading}/>}
      </>
    </KanbanBulkSelectionProvider>
  );
  return (
    (
      <BoardCardDataProvider project={_currentProject} enabled>{board}</BoardCardDataProvider>
    )
  );
};

const ArchivedTasksOnBoard = ({
  projectId,
  children,
}: {
  projectId: number;
  children: (archivedTasks: ITask[]) => React.ReactNode;
}) => {
  const { data: archivedTasks = [] } = useGetArchivedTasksOnBoard(
    projectId,
    true
  );

  return <>{children(archivedTasks)}</>;
};

export default HomePage;
