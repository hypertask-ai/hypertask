import type { TaskId, UserId } from "@/lib/ids";
import { postJsonWithResponse } from "@/lib/httpClient";
import toast from "react-hot-toast";
import { notifyError } from "@/lib/errors/userError";
import globalAPIHandlers from "@/utils/api/global";
import taskDetailConfig from "@/lib/configs/taskDetail.config";
import type { TaskDetailContext } from "./TaskDetailContext";
import { refreshTaskDetailReadAfterWrite } from "@/lib/taskDetailReads";
import UpdateKanban from "@/hooks/MultiPages/useUpdateTaskInBoards";
export function useTaskDetailModalActions(getContext: () => TaskDetailContext) {
  const { deleteTodo } = UpdateKanban();
  const { showPriorityModal, currentTask, setShowPriorityModal, queryClient, activeItem, setShowRemindMeModal, searchParams, navigateToNextTask, showEstimateModal, setShowEstimateModal, setCurrentTask, setShowDueDateModal, setShowRemoveSubtaskModal, onGoback, navigate, _parsedTask, setCurrentProject, followers, currentUser, followerKeyPrefix, removeRelation } = getContext();

  const togglePriorityModal = (refresh?: boolean) => {
    const { updateActiveItemAndItemInView } = getContext();
    if (!showPriorityModal && currentTask)
      updateActiveItemAndItemInView(currentTask.id);
    setShowPriorityModal((prev) => !prev);
    if (refresh) {
      if (currentUser?.id && currentTask?.id) refreshTaskDetailReadAfterWrite(queryClient, currentUser.id as UserId, currentTask.id as TaskId);
      queryClient.refetchQueries({ queryKey: [taskDetailConfig.queryKeys.priority, activeItem] });
    }
  };

  const toggleRemindMeModal = async (refresh?: boolean) => {
    setShowRemindMeModal((prev) => !prev);
    if (refresh) {
      const inboxFlow = searchParams?.get("inboxFlow");
      navigateToNextTask(true, true, true, "forceNavigate", inboxFlow);
    }
  };

  const toggleEstimateModal = (refresh?: boolean) => {
    const { updateActiveItemAndItemInView } = getContext();
    if (!showEstimateModal && currentTask)
      updateActiveItemAndItemInView(currentTask.id);
    setShowEstimateModal((prev) => !prev);
    if (refresh) {
      if (currentUser?.id && currentTask?.id) refreshTaskDetailReadAfterWrite(queryClient, currentUser.id as UserId, currentTask.id as TaskId);
      queryClient.refetchQueries({ queryKey: [taskDetailConfig.queryKeys.estimate, activeItem] });
    }
  };

  const setDueDateCallback = (date: Date | undefined) => {
    if (!currentTask) return;
    setCurrentTask((old) => {
      if (!old) return old;
      return { ...old, dueDate: date };
    });
  };

  const toggleDueDate = (refresh?: boolean) =>
    {
    return setShowDueDateModal((prev) => !prev);
  };

  const toggleRemoveSubtaskModal = () =>
    {
    return setShowRemoveSubtaskModal((prev) => !prev);
  };

  const deleteTask = async (state: boolean) => {
    const { toggleDeleteModal } = getContext();
    if (!state) return toggleDeleteModal();
    if (!currentTask || !state) return;
    try {
      const response = await globalAPIHandlers.deleteTaskAPI(currentTask.id);
      await deleteTodo("Undo task delete", {
          id: currentTask.id,
          projectId: currentTask.projectId,
          status: "Deleted",
        });
      if (currentUser?.id) refreshTaskDetailReadAfterWrite(queryClient, currentUser.id as UserId, currentTask.id as TaskId, { status: taskDetailConfig.taskStatus.deleted });
      console.log("🚀 ~ deleteTask ~ response:", response);
      setCurrentTask((old) => {
        if (!old) return old;
        return { ...old, status: taskDetailConfig.taskStatus.deleted };
      });
      await queryClient.refetchQueries({ queryKey: [taskDetailConfig.queryKeys.projectsAll] });
      navigate("Replace", `/project?id=${currentTask.projectId}`);
    } catch (error: any) {
      console.log("🚀 ~ deleteTask ~ error:", error);
      notifyError(error, { action: "delete-task", fallback: taskDetailConfig.toastMessages.errorDeletingTask });
    } finally {
      toggleDeleteModal();
    }
  };

  const getTask = async (refresh = true) => {
    if (refresh && !(window.history.state?.cachedTaskDetail &&
      new URLSearchParams(window.location.search).get("inboxFlow") === "true")) {
      navigate(taskDetailConfig.navigation.refresh);
    }
    if (_parsedTask && _parsedTask.id !== taskDetailConfig.taskIds.newTask) {
      setCurrentProject(_parsedTask.project);
    }
  };

  const UnFollowCallback = () => {
    const matchedObject = followers.find(
      (item) => item.userId === currentUser?.id
    );
    UnFollow(matchedObject?.id);
  };

  const UnFollow = async (id: any) => {
    if (id) {
      try {
        const response = await postJsonWithResponse(taskDetailConfig.apiEndpoints.unfollowTask, { id });
        if (response.status === taskDetailConfig.httpStatus.ok) {
          if (currentUser?.id && currentTask?.id) refreshTaskDetailReadAfterWrite(queryClient, currentUser.id as UserId, currentTask.id as TaskId);
          queryClient.refetchQueries({
            queryKey: [followerKeyPrefix, currentTask?.id],
          });
        }
      } catch (error) {
        console.log(error);
      }
    }
  };

  const removeRelationHandler = async (relationId: number) => {
    const response = await removeRelation(relationId);
    if (response) {
      setCurrentTask((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          relatedFromTasks: prev?.relatedFromTasks?.filter(
            (item) => item.id !== relationId
          ),
          relatedToTasks: prev?.relatedToTasks?.filter(
            (item) => item.id !== relationId
          ),
        };
      });
    }
  };
  return { togglePriorityModal, toggleRemindMeModal, toggleEstimateModal, setDueDateCallback, toggleDueDate, toggleRemoveSubtaskModal, deleteTask, getTask, UnFollowCallback, UnFollow, removeRelationHandler };
}
