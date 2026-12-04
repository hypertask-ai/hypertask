import { getAllSubTasks } from "@/app/[...boardURL]/serverActions";
import { ITask } from "@/models/model";
import { boardSearchAtom, currentProjectAtom } from "@/store";
import { useEffect, useRef, useState } from "react";
import { useRecoilState } from "@/lib/state";
import { notifyError } from "@/lib/errors/userError";

export interface ITaskDeleteInfo {
  id: number;
  section: string;
  parentTask?: ITask;
}

const useKanbanModalStates = () => {
  const [showManageColumnsModal, setShowMoveModal] = useState<boolean>(false);
  const [showViewsModal, setShowViewsModal] = useState<boolean>(false);
  const [showManageViewsModal, setManageViewsModal] = useState<boolean>(false);
  const [currentProject] = useRecoilState(currentProjectAtom);
  const currentProjectIdRef = useRef(currentProject?.id);
  currentProjectIdRef.current = currentProject?.id;
  const [boardSearch, setBoardSearch] = useRecoilState(boardSearchAtom);
  const showSearchTasks =
    boardSearch.open && boardSearch.projectId === currentProject?.id;
  const [showDeleteTaskModal, setShowDeleteTaskModal] =
    useState<boolean>(false);
  const [taskInfo, setTaskInfo] = useState<ITaskDeleteInfo | undefined>(
    undefined
  );
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [tasksToDelete, setTasksToDelete] = useState<number[]|undefined>([])
  const toggleSaveViewsModal = () => setShowSaveModal((prev) => !prev);

  useEffect(() => {
    setShowMoveModal(false);
    setShowViewsModal(false);
    setManageViewsModal(false);
    setShowDeleteTaskModal(false);
    setTaskInfo(undefined);
    setTasksToDelete(undefined);
    setShowSaveModal(false);
  }, [currentProject?.id]);

  const toggleViewsModal = (switchToManage?: boolean) => {
    if (switchToManage) {
      setManageViewsModal(true);
      setShowViewsModal(false);
      return;
    }
    setShowViewsModal((prev) => !prev);
  };

  const toggleSearchTasks = (val: boolean) =>
    setBoardSearch((s) => ({
      open: val,
      keyword:
        val && s.projectId === currentProject?.id ? s.keyword : "",
      projectId: val ? currentProject?.id ?? null : null,
    }));

  const toggleManageViewsModal = () => setManageViewsModal((prev) => !prev);

  const toggleDeleteModal = async (state: boolean, task?: ITaskDeleteInfo) => {
    if (state) {
        if(!task) return
        setTaskInfo(task)
        const lookupProjectId = currentProjectIdRef.current
        try {
          const allTasks : number[] | undefined = await getAllSubTasks(task.id)
          if (currentProjectIdRef.current !== lookupProjectId) return
          setTasksToDelete(allTasks)
          setShowDeleteTaskModal(true)
        } catch (error: any) {
          if (currentProjectIdRef.current !== lookupProjectId) return
          setTaskInfo(undefined)
          notifyError(error, { action: "load-subtasks-for-delete", fallback: "Unable to load sub-tasks for delete" })
        }
    }else{
        setShowDeleteTaskModal(false)
        setTaskInfo(undefined)
        setTasksToDelete(undefined)
    }
  };

  return {
    showSaveModal,
    toggleSaveViewsModal,
    showManageViewsModal,
    toggleManageViewsModal,
    toggleViewsModal,
    showViewsModal,
    setShowViewsModal,
    showManageColumnsModal,
    setShowManageColumnsModal: setShowMoveModal,
    showDeleteTaskModal,
    toggleDeleteModal,
    taskInfo,
    setTaskInfo,
    tasksToDelete,
    setTasksToDelete,
    showSearchTasks,
    toggleSearchTasks,
  };
};

export default useKanbanModalStates;
