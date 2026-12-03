import { HTPR_7865_AGENT_CREATOR_FILTER_FLAG } from "@/lib/flags/definitions/htpr-7865-agent-creator-filter";
import { HTPR_7975_COLUMN_WORK_LIMITS_FLAG } from "@/lib/flags/definitions/htpr-7975-column-work-limits";
import { HTPR_8927_BOARD_CARD_OVERFLOW_FLAG } from "@/lib/flags/definitions/htpr-8927-board-card-overflow";
import { HTPR_8628_KANBAN_STICKY_HEADER_FLAG } from "@/lib/flags/definitions/htpr-8628-kanban-sticky-header";
import { HTPR_7725_SAVED_VIEW_ASSIGNEE_FLAG, HTPR_7776_DEFAULT_VIEW_FILTERS_FLAG } from "@/lib/flags/keys";


import dynamic from "next/dynamic";
import { useFirstScreenSurface } from "@/lib/firstScreen/SurfaceContext";
import { getViewAppliedArchivedTasks } from "@/utils/helperFunctions/Views/ArchivedTasksHelper";
import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { rememberLoadedModule } from "@/lib/boardStartup/loadedModule";
import { useFlag } from "@/hooks/useFlag";
import { useHydrated } from "@/hooks/General/useHydrated";
import { HTPR_7644_BOARD_CARDS_FIRST_DRAW_FLAG } from "@/lib/flags/definitions/htpr-7644-board-cards-first-draw";
import { HTPR_7695_COLUMN_REVEAL_AHEAD_FLAG } from "@/lib/flags/definitions/htpr-7695-column-reveal-ahead";
import { HTPR_9829_BOARD_MOBILE_LAYOUT_STABILITY_FLAG } from "@/lib/flags/definitions/htpr-9829-board-mobile-layout-stability";
import { HTPR_9889_BOARD_CARD_STABILITY_FLAG } from "@/lib/flags/definitions/htpr-9889-board-card-stability";
import { HTPR_9901_BOARD_CARD_BOUNCE_FLAG } from "@/lib/flags/definitions/htpr-9901-board-card-bounce";
import { getActiveSubtaskSettingFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { HTPR_9075_CARD_PROPERTY_ROW_FLAG } from "@/lib/flags/definitions/htpr-9075-card-property-row";
import { estimatedTaskCardHeight, fittedTaskCardHeight } from "@/lib/boardStartup/taskCardHeight";
import { useCardParts } from "@/hooks/General/useCardParts";
import { EMPTY_CARD_PARTS } from "@/lib/kanban/cardParts";
const taskModule = rememberLoadedModule(() => import("../KanbanTaskComponents/task"));
const loadTask = taskModule.load;
if (typeof window !== "undefined") {
  void loadTask().catch(() => {});
}
const SeededTask = dynamic(() => import("../KanbanTaskComponents/task"));
const Task = dynamic(loadTask, {
  ssr: false,
  loading: () => <LoadingTaskSkeleton />,
});
import { activeItemAtom, activeSectionAtom, activeSectionIdAtom, showCommandsAtom, isActiveSectionSelector, tasksPlayListAtom } from "@/store";
import { useRecoilValue, useSetRecoilState } from "@/lib/state";
import { Draggable, Droppable, type DraggableProvided } from "@hello-pangea/dnd";

import { MobileViewContext } from "@/lib/contexts/mobileContext";
import NewTaskButton from "@/components/PageComponents/Kanban/KanbanSectionComponents/NewTaskButton";
import NewTask from "@/components/Common/newTask";
import useSections from "@/hooks/Homepage/useSections";
import { useKanbanModalStatesContext } from "@/lib/contexts/Kanban/KanbanContainer/KanbanModalContext";
import "@/styles/kanban/column.scss";
import globalConstants from "@/lib/constants";
import useDarkMode from "@/hooks/MultiPages/HTC/useDarkMode";
import { IProject, ISection, ITask, IUser } from "@/models/model";
import {
  sortingModeLabel,
  TBoardSortingViewMode,
  TBoardSubtaskSetting,
} from "@/models/Views/model";
import { CommandMode } from "@/models/enums";
import { getManageColumnRows } from "@/components/Modals/commands/manageColumnTaskCounts";
import ProgressiveTaskPlaceholder from "../KanbanTaskComponents/ProgressiveTaskPlaceholder";
import useHypertasksNavigate from "@/hooks/MultiPages/Route/useHypertasksNavigate";
import {
  boardCardsCanDraw,
  getMobileSectionObserverOptions,
  getProgressiveTaskRenderMode,
  knownSubtaskSetting,
  readyBoardTaskRenderer,
  shouldWarmInitialBoardTasks,
} from "@/lib/boardStartup/mobileProgressiveRendering";

export const LARGE_BOARD_PROGRESSIVE_RENDER_THRESHOLD = 40;
const INITIAL_PROGRESSIVE_TASKS_PER_SECTION = 2;
const PROGRESSIVE_REVEAL_SETTLE_MS = 160;

const TaskSkeleton = ({ provided, minHeight }: { provided?: DraggableProvided; minHeight?: number }) => {
  return (
    <div
      ref={provided?.innerRef}
      {...provided?.draggableProps}
      style={provided?.draggableProps.style}
      data-kanban-task-skeleton=""
      className="outline-none rounded-[5px]"
    >
      <div className={`shadow-md border-l-4 border-transparent bg-cardBackground rounded-[4px] outline-none ${minHeight === undefined ? "min-h-[100px]" : ""}`} style={{ minHeight }} />
    </div>
  );
};

const LoadingTaskSkeleton = () => {
  const stableHeight = useFlag(HTPR_9829_BOARD_MOBILE_LAYOUT_STABILITY_FLAG);
  return <TaskSkeleton minHeight={stableHeight ? estimatedTaskCardHeight() : undefined} />;
};

export const Section = ({
  section,
  moveItemUp,
  updateAssignees,
  index,
  moveItemDown,
  moveItemLeft,
  moveItemRight,
  markAsDone,
  archiveNotification,
  currentSetting,
  activeSortingMode,
  archivedTasks,
  showArchivedOnBoard,
  hiddenBySearch = false,
  dragHandleProps,
  draggableProps,
  draggableInnerRef,
  membersById,
  progressiveRendering,
  renderAllTasks,
  dragDisabled = false,
  project,
  firstTaskPointer,
}: {
  section: ISection;
  currentSetting: TBoardSubtaskSetting;
  archivedTasks?: ITask[];
  showArchivedOnBoard?: boolean;
  archiveNotification: (sectionId: number, itemId: number) => void;
  updateAssignees: (sectionId: number, itemId: number, assignees?: any) => void;
  moveItemUp: (sectionId: number, itemId: number) => Promise<void>;
  moveItemDown: (sectionId: number, itemId: number) => Promise<void>;
  moveItemLeft: (sectionId: number, itemId: number) => Promise<void>;
  moveItemRight: (sectionId: number, itemId: number) => Promise<void>;
  markAsDone: (section: string, itemId: number, parentTask?: ITask) => void;
  index: number;
  hiddenBySearch?: boolean;
  activeSortingMode: TBoardSortingViewMode;
  dragHandleProps?: DraggableProvided["dragHandleProps"];
  draggableProps?: DraggableProvided["draggableProps"];
  draggableInnerRef?: DraggableProvided["innerRef"];
  membersById: Map<number, IUser>;
  progressiveRendering: boolean;
  renderAllTasks: boolean;
  dragDisabled?: boolean;
  project: IProject;
  firstTaskPointer?: React.ReactNode;
}) => {
  const snapshot = useFirstScreenSurface();
  const [seeded] = useState(() => Boolean(snapshot));
  const hydrated = useHydrated();
  let firstDrawTask: ReturnType<typeof taskModule.loaded> = null;
  if (useFlag(HTPR_7644_BOARD_CARDS_FIRST_DRAW_FLAG)) firstDrawTask = taskModule.loaded();
  const [loadedTask] = useState(() => (seeded || !hydrated ? null : firstDrawTask));
  const TaskRenderer = seeded ? SeededTask : loadedTask?.default ?? Task;
  const currentProject = project;
  const workLimits = useFlag(HTPR_7975_COLUMN_WORK_LIMITS_FLAG);
  const cardOverflowClamp = useFlag(HTPR_8927_BOARD_CARD_OVERFLOW_FLAG);
  const stickyHeader = useFlag(HTPR_8628_KANBAN_STICKY_HEADER_FLAG);
  const stableCardHeight = useFlag(HTPR_9829_BOARD_MOBILE_LAYOUT_STABILITY_FLAG);
  const fittedCardHeight = useFlag(HTPR_9889_BOARD_CARD_STABILITY_FLAG);
  const collapseEmptyRow = useFlag(HTPR_9075_CARD_PROPERTY_ROW_FLAG);
  const cardBounceFix = useFlag(HTPR_9901_BOARD_CARD_BOUNCE_FLAG);
  const knownCardParts = useCardParts();
  const cardParts = knownCardParts ?? EMPTY_CARD_PARTS;
  const activeItem = useRecoilValue(activeItemAtom);
  const active = useRecoilValue(isActiveSectionSelector(index));
  const setActiveSection = useSetRecoilState(activeSectionAtom);
  const setActiveSectionId = useSetRecoilState(activeSectionIdAtom);
  const setTasksPlayList = useSetRecoilState(tasksPlayListAtom);
  const { navigateToTask } = useHypertasksNavigate();
  const [revealedTaskIds, setRevealedTaskIds] = useState<Set<number>>(
    () => new Set(),
  );
  const [taskModuleReady, setTaskModuleReady] = useState(seeded || loadedTask !== null);
  const [taskModuleFailed, setTaskModuleFailed] = useState(false);
  const BoardTask = readyBoardTaskRenderer({
    fallback: TaskRenderer,
    loaded: seeded ? null : taskModule.loaded()?.default,
    ready: cardBounceFix && taskModuleReady,
  });
  const cardsCanDraw = !cardBounceFix || boardCardsCanDraw({ seeded, cardParts: knownCardParts });
  const [mobileSectionNearViewport, setMobileSectionNearViewport] = useState(
    index === 0,
  );
  const pendingFocusTaskId = useRef<number | null>(null);
  const intersectingTaskIds = useRef<Set<number>>(new Set());
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isMbl = useContext(MobileViewContext);
  const agentCreatorFilterEnabled = useFlag(HTPR_7865_AGENT_CREATOR_FILTER_FLAG);
  const assigneeFixEnabled = useFlag(HTPR_7725_SAVED_VIEW_ASSIGNEE_FLAG);
  const defaultFiltersFixEnabled = useFlag(HTPR_7776_DEFAULT_VIEW_FILTERS_FLAG);
  const revealAheadInColumn = useFlag(HTPR_7695_COLUMN_REVEAL_AHEAD_FLAG);
  const cardLayout = {
    parts: cardParts,
    subtaskSetting: cardBounceFix ? knownSubtaskSetting(currentSetting, () => getActiveSubtaskSettingFromProject(project)) : currentSetting,
    isMobile: isMbl,
    collapseEmptyRow,
  };
  const shouldWarmInitialTasks = shouldWarmInitialBoardTasks({
    isMobile: isMbl,
    progressiveRendering,
    sectionNearViewport: mobileSectionNearViewport,
  });
  const handleSectionClick = useCallback(() => {
    setActiveSection(index);
    setActiveSectionId(section.sectionId ?? null);
  }, [index, section.sectionId, setActiveSection, setActiveSectionId]);

  useEffect(() => {
    if (active) setActiveSectionId(section.sectionId ?? null);
  }, [active, section.sectionId, setActiveSectionId]);

  const {
    sectionRef,
    createTaskAt,
    tasksPlayList,
    showAddItem,
    newTaskDraftTitle,
    setNewTaskDraftTitle,
    position: newTaskPosition,
    invokeCreateItem,
    onCancelCreate,
    topInputRef,
    bottomInputRef,
  } = useSections({
    active,
    items: section.items ?? [],
    index,
    title: section.section_title,
    sectionId: section.sectionId!,
    projectId: currentProject?.id!,
  });

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const preloadTask = (attempt: number) => {
      void loadTask()
        .then(() => {
          if (cancelled) return;
          setTaskModuleFailed(false);
          setTaskModuleReady(true);
        })
        .catch(() => {
          if (cancelled) return;
          if (attempt === 0) {
            retryTimer = setTimeout(() => preloadTask(1), 1_500);
            return;
          }
          setTaskModuleFailed(true);
        });
    };
    preloadTask(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []);

  useEffect(() => {
    if (!isMbl || !progressiveRendering || mobileSectionNearViewport) return;
    const sectionElement = sectionRef.current as HTMLElement | null;
    if (!sectionElement || typeof IntersectionObserver === "undefined") {
      setMobileSectionNearViewport(true);
      return;
    }

    const horizontalScroller = sectionElement.closest<HTMLElement>(
      ".homepage-container-tag",
    );
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setMobileSectionNearViewport(true);
        observer.disconnect();
      },
      getMobileSectionObserverOptions(horizontalScroller),
    );
    observer.observe(sectionElement);
    return () => observer.disconnect();
  }, [
    isMbl,
    mobileSectionNearViewport,
    progressiveRendering,
    sectionRef,
  ]);

  const revealTask = useCallback((taskId: number, restoreFocus = false) => {
    if (!taskModuleReady) return;
    if (restoreFocus) pendingFocusTaskId.current = taskId;
    setRevealedTaskIds((current) => {
      if (current.has(taskId)) return current;
      const next = new Set(current);
      next.add(taskId);
      return next;
    });
  }, [taskModuleReady]);

  const openTask = useCallback(
    (task: ITask) => {
      if (task.uniqueIndex === undefined) return;
      setTasksPlayList(tasksPlayList);
      navigateToTask(task.projectId, task.uniqueIndex, "push", undefined, task);
    },
    [navigateToTask, setTasksPlayList, tasksPlayList],
  );

  useEffect(() => {
    if (
      !progressiveRendering ||
      !taskModuleReady ||
      !cardsCanDraw ||
      renderAllTasks ||
      !shouldWarmInitialTasks
    ) return;
    const root = sectionRef.current as HTMLElement | null;
    if (!root || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const taskId = Number.parseInt(
            (entry.target as HTMLElement).dataset.progressiveTaskId ?? "",
            10,
          );
          if (!Number.isFinite(taskId)) continue;
          if (entry.isIntersecting) intersectingTaskIds.current.add(taskId);
          else intersectingTaskIds.current.delete(taskId);
        }

        if (revealTimer.current) clearTimeout(revealTimer.current);
        revealTimer.current = setTimeout(() => {
          revealTimer.current = null;
          const nearbyTaskIds = [...intersectingTaskIds.current];
          if (nearbyTaskIds.length === 0) return;
          setRevealedTaskIds((current) => {
            if (nearbyTaskIds.every((taskId) => current.has(taskId))) {
              return current;
            }
            return new Set([...current, ...nearbyTaskIds]);
          });
        }, PROGRESSIVE_REVEAL_SETTLE_MS);
      },
      revealAheadInColumn
        ? {
            root: root.querySelector<HTMLElement>(
              isMbl
                ? `#tasks-list-${index}`
                : `#droppable-section-container-${section.sectionId}`,
            ),
            rootMargin: "100% 0px",
          }
        : {
            rootMargin: "240px 160px",
          },
    );

    root
      .querySelectorAll<HTMLElement>("[data-progressive-task-id]")
      .forEach((element) => observer.observe(element));
    return () => {
      observer.disconnect();
      intersectingTaskIds.current.clear();
      if (revealTimer.current) {
        clearTimeout(revealTimer.current);
        revealTimer.current = null;
      }
    };
  }, [
    cardsCanDraw,
    index,
    isMbl,
    progressiveRendering,
    renderAllTasks,
    revealAheadInColumn,
    section.items,
    section.sectionId,
    sectionRef,
    shouldWarmInitialTasks,
    taskModuleReady,
  ]);

  useEffect(() => {
    const currentTaskIds = new Set((section.items ?? []).map((task) => task.id));
    setRevealedTaskIds((current) => {
      const retained = [...current].filter((taskId) => currentTaskIds.has(taskId));
      return retained.length === current.size ? current : new Set(retained);
    });
  }, [section.items]);

  useLayoutEffect(() => {
    const taskId = pendingFocusTaskId.current;
    if (taskId === null || !revealedTaskIds.has(taskId)) return;
    const restoreFocus = () => {
      const taskElement = document.getElementById(`task-${taskId}`);
      if (taskElement && !taskElement.dataset.progressiveTaskId) {
        pendingFocusTaskId.current = null;
        taskElement.focus();
        return true;
      }
      return false;
    };
    if (restoreFocus()) return;

    const observer = new MutationObserver(() => {
      if (restoreFocus()) observer.disconnect();
    });
    observer.observe(sectionRef.current ?? document.body, {
      childList: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [revealedTaskIds, sectionRef]);

  const archivedTasksForSection = useMemo(
    () =>
      showArchivedOnBoard
        ? getViewAppliedArchivedTasks(
            archivedTasks,
            section.sectionId,
            currentProject,
            { legacyAgentAssigneeMatch: !assigneeFixEnabled, agentCreatorFilterEnabled, legacyMissingPersonalViewFilters: !defaultFiltersFixEnabled },
          )
        : [],
    [archivedTasks, agentCreatorFilterEnabled, assigneeFixEnabled, defaultFiltersFixEnabled, currentProject, section.sectionId, showArchivedOnBoard]
  );
  const archivedTasksPlayList = useMemo(
    () =>
      showArchivedOnBoard
        ? [
            ...tasksPlayList,
            ...archivedTasksForSection.map((task) => ({
              id: task.id,
              projectId: task.projectId,
              uniqueIndex: task.uniqueIndex,
            })),
          ]
        : tasksPlayList,
    [archivedTasksForSection, showArchivedOnBoard, tasksPlayList]
  );
  const topSectionPayload = useMemo(
    () => ({
      sectionId: section.sectionId!,
      sectionTitle: section.section_title,
      position: "top" as const,
      priority:
        currentProject?.sorting_mode === "Priority"
          ? globalConstants.PriorityConstants[1]
          : undefined,
    }),
    [currentProject?.sorting_mode, section.sectionId, section.section_title]
  );
  const bottomSectionPayload = useMemo(
    () => ({
      sectionId: section.sectionId!,
      sectionTitle: section.section_title,
      position: "bottom" as const,
    }),
    [section.sectionId, section.section_title]
  );

  return (
    <Droppable
      droppableId={index.toString()}
      key={index.toString()}
    >
      {(provided, snapshot) => (
        <div
          ref={(element) => {
            sectionRef.current = element;
            draggableInnerRef?.(element);
          }}
          {...draggableProps}
          tabIndex={-1}
          onClick={handleSectionClick}
          data-kanban-cleanup=""
          className={`
              ${hiddenBySearch ? "hidden" : ""}
              ${
                isMbl
                  ? "min-w-[300px]  pb-4"
                  : " border-[1px] border-pageBackground group/main focus:border-[1px] focus:border-white-black mobileResponsive md:w-full flex flex-col items-start h-auto "
              }
                focus:outline-none  bg-containerBackground shadow-md rounded-md
                max-h-inherit section-container relative${cardOverflowClamp ? " min-w-0 overflow-x-hidden" : ""}
                `}
        >
          {!isMbl &&
            currentProject &&
            activeSortingMode !== "Manual" &&
            snapshot.isDraggingOver && (
              <DragoverOverlay mode={activeSortingMode} />
            )}

          <div
            id={`droppable-section-container-${section.sectionId}`}
            {...provided.droppableProps}
            style={{ scrollBehavior: "unset" }}
            ref={provided.innerRef}
            data-title={section.section_title}
            data-board-scroll-ready={cardsCanDraw && (taskModuleReady || taskModuleFailed)}
            className={`
              ${isMbl ? "" : cardOverflowClamp ? "overflow-x-hidden overflow-y-auto " : "overflow-y-auto "}
              w-full sm:pb-20 h-full  max-h-inherit 
              scrollbar-thin 
              hover:scrollbar-thumb-list-scroll-hover
              scrollbar-thumb-list-scroll
              scrollbar-track-kanban-column-scrollbar
              `}
            data-kanban-cleanup-scroll=""
          >
            <div
              {...dragHandleProps}
              data-sticky-header-fix={stickyHeader ? "" : undefined}
              className="task-detail-heading-tag bg-containerBackground py-2 pl-5 pr-2 !cursor-default"
            >
              <TitleAndTasks
                itemLen={section.items?.length ?? 0}
                wipLimit={workLimits ? section.wipLimit : null}
                wipCount={!workLimits || section.wipLimit == null ? 0 : getManageColumnRows([section], currentProject.tasks)[0].taskCount}
                title={section.section_title}
                id={section.sectionId!}
              />
              {!showAddItem && (
                <div className="relative">
                  <NewTaskButton
                    buttonPosition="top"
                    createTaskAt={createTaskAt}
                    sectionPayload={topSectionPayload}
                  />
                  {firstTaskPointer}
                </div>
              )}
            </div>
            <div
              id={`tasks-list-${index}`}
              className={`
                ${isMbl ? " scrollbar-thin  overflow-y-auto max-h-[98%]" : ""}
                ${cardOverflowClamp
                  ? "w-full min-w-0 max-w-full overflow-x-hidden px-2 space-y-4 mt-0"
                  : "\"w-full px-2 space-y-4 mt-0\""}`}
            >
              {showAddItem && newTaskPosition === "top" && (
                <NewTask
                  title={newTaskDraftTitle}
                  onTitleChange={setNewTaskDraftTitle}
                  inputRef={topInputRef}
                  invokeCreateItem={invokeCreateItem}
                  onCancelCreate={onCancelCreate}
                />
              )}
              {cardsCanDraw && (section.items ?? []).map((task: ITask, i: number) => {
                const shouldRenderTask =
                  !progressiveRendering ||
                  (!seeded && typeof IntersectionObserver === "undefined") ||
                  renderAllTasks ||
                  (shouldWarmInitialTasks &&
                    i < INITIAL_PROGRESSIVE_TASKS_PER_SECTION) ||
                  task.id === activeItem ||
                  revealedTaskIds.has(task.id);
                const renderMode = getProgressiveTaskRenderMode({
                  isMobile: isMbl,
                  taskModuleReady,
                  taskModuleFailed,
                  shouldRenderTask,
                });
                return (
                  <Draggable
                    shouldRespectForcePress={false}
                    key={`task-${task.id}`}
                    draggableId={`task-${task.id}`}
                    index={i}
                    isDragDisabled={!taskModuleReady || dragDisabled}
                  >
                    {(provided, snapshot) =>
                      renderMode === "skeleton" ? (
                        <TaskSkeleton
                          provided={provided}
                          minHeight={
                            fittedCardHeight
                              ? fittedTaskCardHeight(task, cardLayout)
                              : stableCardHeight
                                ? estimatedTaskCardHeight(task, currentSetting)
                                : undefined
                          }
                        />
                      ) : renderMode === "placeholder" ? (
                        <ProgressiveTaskPlaceholder
                          task={task}
                          provided={provided}
                          onReveal={revealTask}
                          onOpen={openTask}
                          keyboardAccessible={taskModuleFailed}
                          minHeight={fittedCardHeight ? fittedTaskCardHeight(task, cardLayout) : undefined}
                        />
                      ) : (
                        <BoardTask
                          task={task}
                          archiveNotification={archiveNotification}
                          tasksPlayList={tasksPlayList}
                          moveItemUp={moveItemUp}
                          moveItemDown={moveItemDown}
                          moveItemLeft={moveItemLeft}
                          moveItemRight={moveItemRight}
                          sectionIndex={index}
                          markAsDone={markAsDone}
                          updateAssignees={updateAssignees}
                          sectionId={section.sectionId!}
                          index={i}
                          project={currentProject}
                          currentSetting={currentSetting}
                          dragProvided={provided}
                          dragSnapshot={snapshot}
                          blockingUser={
                            task.waitingOnUser ??
                            (task.waitingOnUserId != null
                              ? membersById.get(task.waitingOnUserId)
                              : undefined)
                          }
                        />
                      )
                    }
                  </Draggable>
                );
              })}
              {cardsCanDraw && archivedTasksForSection.map((task: ITask, i: number) => {
                return (
                  <BoardTask
                    task={task}
                    archiveNotification={archiveNotification}
                    tasksPlayList={archivedTasksPlayList}
                    moveItemUp={moveItemUp}
                    moveItemDown={moveItemDown}
                    moveItemLeft={moveItemLeft}
                    moveItemRight={moveItemRight}
                    sectionIndex={index}
                    markAsDone={markAsDone}
                    updateAssignees={updateAssignees}
                    sectionId={section.sectionId!}
                    key={`archived-task-${task.id}`}
                    index={(section.items?.length ?? 0) + i}
                    project={currentProject}
                    currentSetting={currentSetting}
                    isArchivedOnBoard
                    blockingUser={
                      task.waitingOnUser ??
                      (task.waitingOnUserId != null
                        ? membersById.get(task.waitingOnUserId)
                        : undefined)
                    }
                  />
                );
              })}
              {showAddItem && newTaskPosition === "bottom" && (
                <NewTask
                  title={newTaskDraftTitle}
                  onTitleChange={setNewTaskDraftTitle}
                  inputRef={bottomInputRef}
                  invokeCreateItem={invokeCreateItem}
                  onCancelCreate={onCancelCreate}
                />
              )}
              {cardsCanDraw && <div className="h-[32px]">
                {!showAddItem && (
                  <NewTaskButton
                    createTaskAt={createTaskAt}
                    buttonPosition="bottom"
                    snapshot={snapshot}
                    sectionPayload={bottomSectionPayload}
                  />
                )}
              </div>}
            </div>

            {provided.placeholder}
          </div>
        </div>
      )}
    </Droppable>
  );
};

const TitleAndTasks = ({
  itemLen,
  wipLimit,
  wipCount,
  title,
  id,
}: {
  itemLen: number;
  wipLimit?: number | null;
  wipCount: number;
  title: string;
  id: number;
}) => {
  const setShowCommands = useSetRecoilState(showCommandsAtom);
  const tabularCount = useFlag(HTPR_9829_BOARD_MOBILE_LAYOUT_STABILITY_FLAG);

  const toggleOnManageColumnsModal = () => {
    setShowCommands({ show: true, mode: CommandMode.ManageColumn })
  };
  return (
    <>
      <div className="flex items-center gap-1.5">
        <p
          onClick={toggleOnManageColumnsModal}
          className="kanban-column-title text-left cursor-pointer text-dense text-white-black"
        >
          {title}
        </p>
        <p
          className={`kanban-column-count text-meta font-medium self-center ${wipLimit != null && wipCount > wipLimit ? "!text-destructive" : "text-text-light-gray"} ${tabularCount ? "tabular-nums" : ""}`}
          title={wipLimit == null ? undefined : `${wipCount} active tasks; limit ${wipLimit}${wipCount > wipLimit ? "; over limit" : ""}`}
          aria-label={wipLimit == null ? undefined : `${wipCount} active tasks; limit ${wipLimit}${wipCount > wipLimit ? "; over limit" : ""}`}
        >
          {wipLimit == null ? (itemLen > 0 ? itemLen : null) : `${wipCount} / ${wipLimit}`}
        </p>
      </div>
    </>
  );
};

const DragoverOverlay = ({ mode }: { mode: TBoardSortingViewMode }) => {
  const darkBg = "rgba(33, 36, 41, .6)";
  const lightBg = "rgba(33, 36, 41, .04)";
  const { effectiveTheme } = useDarkMode();
  const styles = {
    background: effectiveTheme
      ? effectiveTheme !== "dark"
        ? lightBg
        : darkBg
      : darkBg,
  };
  return (
    <div
      style={{ ...styles }}
      className="   grid justify-center pt-[35vh]  absolute h-[100%] rounded w-full z-10"
    >
      <span className="py-2 px-3 space-y-2 h-fit sticky top-[35vh]  border-[1px] rounded font-normal text-content text-white-black bg-containerBackground">
        <p>Drop here to move to this column.</p>
        <p>
          This board is sorted by {sortingModeLabel(mode)}
        </p>
      </span>
    </div>
  );
};
export default React.memo(Section);
