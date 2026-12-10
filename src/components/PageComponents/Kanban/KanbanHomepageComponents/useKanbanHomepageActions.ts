import { useCallback } from "react";
import toast from "react-hot-toast";
import type { IEstimate, IPriority, IProject, ISection, IStatus, ITask, IUser } from "@/models/model";
import { activeItemAtom } from "../../../../store";
import { nextFocusAfterRemoval } from "@/utils/helperFunctions/focusAfterRemoval";

type BoardLatestRef = {
  current: {
    _currentProject: IProject;
    displaySections: ISection[];
    sections: ISection[];
    getProjectIdxAndAllData: (...args: any[]) => any;
    updateActiveItemAndItemInView: (...args: any[]) => any;
    mutationHandler: (...args: any[]) => any;
    updateTaskInCache: (...args: any[]) => any;
  };
};

type BoardStore = { get: (...args: any[]) => any };

type TaskFieldUpdateDeps = {
  _currentProject: IProject;
  queryClient: { getQueryData: (...args: any[]) => any };
  updateTaskInCache: (...args: any[]) => any;
};

export const selectBoardMembers = (membersAndOwner?: { owner?: IUser; members?: Array<{ user?: IUser }> }) => {
  const members = new Map<number, IUser>();
  const owner = membersAndOwner?.owner as IUser | undefined;
  if (owner) members.set(owner.id, owner);
  for (const member of membersAndOwner?.members ?? []) {
    if (member.user) members.set(member.user.id, member.user);
  }
  return members;
};

export const selectBulkSelectionItems = (displaySections: ISection[]) =>
  displaySections.flatMap((section) => {
    const sectionId = section.sectionId ?? section.id;
    return (section.items ?? []).map((task) =>
      task.sectionId == null && sectionId != null
        ? { ...task, sectionId }
        : task,
    );
  });

export const useUpdateParentTask = (latestRef: BoardLatestRef) =>
  useCallback((parentTask: ITask, subTaskId: number, status: IStatus) => {
    const {
      _currentProject,
      getProjectIdxAndAllData,
      updateTaskInCache,
    } = latestRef.current;
    const { allData, projectToUpdateIndex } = getProjectIdxAndAllData(
      _currentProject?.id
    );
    if (
      !allData ||
      !allData.updatedProjects ||
      projectToUpdateIndex === undefined ||
      projectToUpdateIndex === -1
    )
      return;
    const projectToUpdate = allData?.updatedProjects[projectToUpdateIndex];
    let updatedSubTasks: ITask[];
    projectToUpdate?.sections?.forEach((section: ISection) => {
      if (section.sectionId === parentTask.sectionId) {
        section.items.forEach((task: ITask) => {
          if (task.id === parentTask.id) {
            const subTasks = [...task.subTasks]
            if (status === "Archive") {
              updatedSubTasks = subTasks.map((subtask) =>
                subtask.id === subTaskId ? { ...subtask, status } : subtask
              );
            } else {
              updatedSubTasks = subTasks.filter(
                (task) => task.id !== subTaskId
              );
            }
          }
        });
      }
    });
    updateTaskInCache(
      { subTasks: updatedSubTasks! },
      parentTask.id,
      _currentProject.id,
      parentTask.sectionId,
      _currentProject
    );
  }, []);

export const useTaskFieldUpdates = ({ _currentProject, queryClient, updateTaskInCache }: TaskFieldUpdateDeps) => {
  const updatePriority = async (sectionId: number, itemId: number) => {
    const priority_data: IPriority | undefined = queryClient.getQueryData(["priority", itemId])
    const taskToReturn = { priority: priority_data }
    toast("Priority updated to " + priority_data?.Priority_Value)
    updateTaskInCache(taskToReturn, itemId, _currentProject.id, sectionId, _currentProject)

  };

  const updateEstimate = async (sectionId: number, itemId: number) => {
    const estimate_data: IEstimate | undefined = queryClient.getQueryData(["estimate", itemId])
    const taskToReturn = { estimate: estimate_data }
    updateTaskInCache(taskToReturn, itemId, _currentProject.id, sectionId, _currentProject)
    estimate_data?.estimate_value && toast("Estimate updated to " + estimate_data?.estimate_value)
  };

  const updateDueDate = (dueDate: Date | undefined, sectionId: number, itemId: number) => {
    const taskToReturn = { dueDate }
    updateTaskInCache(taskToReturn, itemId, _currentProject.id, sectionId, _currentProject)

  }

  return { updatePriority, updateEstimate, updateDueDate };
};

export const useArchiveNotification = (
  store: BoardStore,
  latestRef: BoardLatestRef,
  undoInboxArchive: (...args: any[]) => any,
) => useCallback(async (sectionId: number, itemId: number) => {
    const {
      displaySections,
      sections,
      _currentProject,
      updateActiveItemAndItemInView,
      getProjectIdxAndAllData,
      mutationHandler,
    } = latestRef.current;
    const activeItem = store.get(activeItemAtom);

    const taskElement = document.getElementById(`task-${itemId}`);
    if (activeItem === itemId || taskElement?.contains(document.activeElement)) {
      const sectionIndex = displaySections.findIndex(
        (section) => section.sectionId === sectionId
      );
      const itemIndex =
        displaySections[sectionIndex]?.items.findIndex(
          (task) => task.id === itemId
        ) ?? -1;
      const nextId = nextFocusAfterRemoval(displaySections, sectionIndex, itemIndex);
      const nextSectionId = nextId
        ? displaySections.find((section) =>
            section.items.some((task) => task.id === nextId)
          )?.sectionId ?? sectionId
        : sectionId;

      updateActiveItemAndItemInView(nextId, _currentProject.id, nextSectionId);
      if (!nextId) {
        setTimeout(() => {
          const container = document.getElementById("sectionsContainer");
          container?.setAttribute("tabindex", "-1");
          container?.focus();
        }, 0);
      }
    }

    const updatedSection = sections.map((section) => {
      if (section.sectionId === sectionId) {
        const updatedItems = section.items.map((task) => {
          if (task.id === itemId) {

            const taskreturn = {
              ...task,
              notifications: [],
              _count: {
                notifications: 0,
                comments: task.totalComments || 0,
              },
            };
            task.notifications && undoInboxArchive(task.notifications[0])
            return taskreturn;
          }
          return task;
        });

        return { ...section, items: updatedItems };
      }
      return section;
    });

    toast("Notifications archived")
    const { allData, projectToUpdateIndex } = await getProjectIdxAndAllData(_currentProject?.id)

    if (!allData || !allData.updatedProjects || projectToUpdateIndex === undefined || projectToUpdateIndex === -1) return;
    mutationHandler(projectToUpdateIndex, updatedSection, allData)
  }, [store, undoInboxArchive]);
