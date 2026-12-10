import { useCallback, useMemo, useRef } from "react";
import type { DragStart, DropResult } from "@hello-pangea/dnd";
import type { IAgent, IAllCommands, ILabel, IProject, ISection, ITask, IUser } from "@/models/model";
import { activeItemAtom } from "../../../../store";
import axiosClient from "@/utils/axiosClient";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import useMoveTaskToSection from "@/hooks/MultiPages/useMoveTaskToSection";
import { useAssignTaskUser } from "@/hooks/Task Detail/useAssignTaskUser";
import { useBoardEdgeAutoScroll } from "@/hooks/Kanban/useBoardEdgeAutoScroll";

type BoardStore = { get: (...args: any[]) => any };

export const useHiddenSectionIndexes = ({
  displaySections,
  searchKeyword,
  searchProjectId,
  projectId,
  timeTrackingEnabled,
  runningOnly,
  timerDataReady,
}: {
  displaySections: ISection[];
  searchKeyword: string;
  searchProjectId: number;
  projectId: number;
  timeTrackingEnabled: boolean;
  runningOnly: boolean;
  timerDataReady: boolean;
}) =>
  useMemo(() => {
    const kw = searchProjectId === projectId ? searchKeyword.trim() : "";
    const filtering = !!kw || (runningOnly && timeTrackingEnabled && timerDataReady);
    if (!filtering) return new Set<number>();
    return new Set(
      displaySections
        .map((section, index) => ((section.items ?? []).length ? -1 : index))
        .filter((index) => index >= 0),
    );
  }, [displaySections, searchKeyword, searchProjectId, projectId, timeTrackingEnabled, runningOnly, timerDataReady]);

export const useHomepageSecondaryActions = ({
  currentProject,
  getBulkSourceSectionId,
  updateTaskInCache,
  sectionsToDisplay,
  showArchivedOnBoard,
  store,
  mobileView,
  boardZoomedOut,
  onTaskDragEnd,
  handleColumnDragEnd,
  progressiveRendering,
  setRenderAllTasks,
}: {
  currentProject: IProject;
  getBulkSourceSectionId: (task: ITask) => number | undefined;
  updateTaskInCache: (...args: any[]) => any;
  sectionsToDisplay: ISection[];
  showArchivedOnBoard: boolean;
  store: BoardStore;
  mobileView: boolean;
  boardZoomedOut: boolean;
  onTaskDragEnd: (result: DropResult) => void;
  handleColumnDragEnd: (result: DropResult) => void;
  progressiveRendering: boolean;
  setRenderAllTasks: (renderAll: boolean) => void;
}) => {
  const moveTaskToSection = useMoveTaskToSection();
  const assignTaskUser = useAssignTaskUser();
  const { start: startEdgeAutoScroll, stop: stopEdgeAutoScroll } = useBoardEdgeAutoScroll();
  const isApple = useDeviceContext();
  const onTaskDragEndRef = useRef(onTaskDragEnd);
  onTaskDragEndRef.current = onTaskDragEnd;

  const moveTaskForBulk = useCallback(
    async (task: ITask, destination: ISection) => {
      const sourceSectionId = getBulkSourceSectionId(task);
      const destinationSectionId = destination.sectionId ?? destination.id;
      if (sourceSectionId == null || destinationSectionId == null) {
        throw new Error("Task column is unavailable");
      }
      if (sourceSectionId === destinationSectionId) return;
      await moveTaskToSection.mutateAsync({
        projectId: currentProject.id,
        taskId: task.id,
        ticketNumber: task.ticketNumber,
        sourceSectionId,
        destinationSectionId,
        destinationSectionTitle: destination.section_title,
      });
    },
    [currentProject.id, getBulkSourceSectionId, moveTaskToSection],
  );

  const assignTaskForBulk = useCallback(
    async (task: ITask, assignee: IUser | IAgent, intent?: "assign" | "unassign" | "toggle") => {
      const updatedAssignees = await assignTaskUser(assignee, task.id, intent ?? "assign");
      updateTaskInCache({ assignees: updatedAssignees }, task.id, currentProject.id, getBulkSourceSectionId(task), currentProject);
    },
    [currentProject, assignTaskUser, getBulkSourceSectionId, updateTaskInCache],
  );

  const labelTaskForBulk = useCallback(
    async (task: ITask, label: ILabel) => {
      const hasLabel = task.taskLabels?.some((taskLabel) => taskLabel.labelId === label.id) ?? false;
      const shouldAssign = !label.check;
      if (hasLabel === shouldAssign) return;
      const response = await axiosClient.post("/labels/assignLabel", {
        taskId: task.id,
        labelId: label.id,
      });
      updateTaskInCache({ taskLabels: response.data }, task.id, currentProject.id, getBulkSourceSectionId(task), currentProject);
    },
    [currentProject, getBulkSourceSectionId, updateTaskInCache],
  );

  const getTaskOptions = useCallback(
    (currentTask: ITask) => {
      const taskProject = currentTask.project ??
        (currentTask.projectId === currentProject.id ? currentProject : undefined);
      return {
        isApple,
        isArchived: currentTask?.status === "Archive",
        hasNotifications: !!(currentTask?._count?.notifications && currentTask?._count?.notifications > 0),
        isKanban: true,
        hasSubtasks: !!(currentTask?.subTasks && currentTask?.subTasks.length > 0),
        hasParent: !!currentTask?.parentTaskId,
        isStarred: !!(currentTask?.savedContent && currentTask?.savedContent?.length > 0),
        timeTrackingEnabled: !!taskProject?.timeTrackingEnabled,
      };
    },
    [currentProject, isApple],
  );

  const createContextOptionsForHTC = useCallback((): IAllCommands => {
    let currentTask: ITask | undefined;
    const activeItem = store.get(activeItemAtom);
    if (activeItem) {
      currentTask = sectionsToDisplay
        .flatMap((section) => section.items)
        .find((item) => item.id === activeItem);
    }
    return {
      context: currentTask ? "Task" : "Kanban",
      task: currentTask
        ? { taskId: currentTask.id, projectId: currentTask.projectId, sectionId: currentTask.sectionId ?? null }
        : undefined,
      showArchivedOnBoard,
      boardZoomedOut: mobileView ? boardZoomedOut : undefined,
      taskOptions: currentTask ? { ...getTaskOptions(currentTask) } : undefined,
      commentOptions: undefined,
    };
  }, [mobileView, boardZoomedOut, getTaskOptions, sectionsToDisplay, showArchivedOnBoard, store]);

  const handleDragStart = useCallback(
    (start: DragStart) => {
      if (start.type === "COLUMN") return;
      if (mobileView) navigator.vibrate?.(10);
      startEdgeAutoScroll();
    },
    [mobileView, startEdgeAutoScroll],
  );

  const handleDragEnd = useCallback(
    (result: DropResult) => {
      stopEdgeAutoScroll();
      setRenderAllTasks(false);
      if (result.type === "COLUMN") {
        handleColumnDragEnd(result);
        return;
      }
      onTaskDragEndRef.current(result);
    },
    [handleColumnDragEnd, setRenderAllTasks, stopEdgeAutoScroll],
  );

  const handleBeforeCapture = useCallback(
    ({ draggableId }: { draggableId: string }) => {
      if (progressiveRendering && draggableId.startsWith("task-")) setRenderAllTasks(true);
    },
    [progressiveRendering, setRenderAllTasks],
  );

  return {
    moveTaskForBulk, assignTaskForBulk, labelTaskForBulk,
    getTaskOptions, createContextOptionsForHTC,
    handleDragStart, handleDragEnd, handleBeforeCapture,
  };
};
