import { setTableStalenessColumns } from "@/store";
import { IProject, IProjectsAll, ISection } from "@/models/model";
import { postJson, putJson } from "@/lib/httpClient";
import toast from "react-hot-toast";
import { notifyError } from "@/lib/errors/userError";
import { setRecurrenceApiHandler } from "@/utils/api/Task Detail";
import type { PickerOption } from "./Modals/OptionPicker";
import { getActiveSortingStackFromProject , getActiveStalenessFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { getAcceptDestination } from "@/utils/triageDestination";
import { openTaskTemplateDraft } from "@/lib/taskTemplatePrefill";
import type { IHTCProps } from "./commandTypes";
import type { useCommandsState } from "./useCommandsState";

type Context = Pick<IHTCProps, "callbackHandler"> &
  Pick<ReturnType<typeof useCommandsState>, "boardCloseHandler" | "inViewObject" | "queryClient" | "taskTemplatePickerForCurrentProject" | "toggleCreateTaskGlobally" | "_currentProject" | "router" | "setCurrentProject" | "saveStalenessToViewAPI" | "boardLayout" | "setTableVisibleColumns" | "setBoardSortingViewAndReturn" | "removeFromListWithStatus" | "setActiveItem" | "moveItem">;

export function createBoardCommandActions(context: Context) {
  const {
  boardCloseHandler, inViewObject, queryClient, taskTemplatePickerForCurrentProject, toggleCreateTaskGlobally,
  _currentProject, router, setCurrentProject, saveStalenessToViewAPI, boardLayout,
  setTableVisibleColumns, setBoardSortingViewAndReturn, callbackHandler, removeFromListWithStatus, setActiveItem,
  moveItem,
  } = context;


  const setRecurrenceHandler = async (option: PickerOption) => {
    boardCloseHandler();
    if (!inViewObject.taskId) return;
    const rule = option.id === null ? null : String(option.id);
    try {
      await setRecurrenceApiHandler(rule, inViewObject.taskId);
      queryClient.invalidateQueries({ queryKey: ["task-", inViewObject.taskId] });
      toast.success(rule ? `Repeats ${option.label.toLowerCase()}` : "Repeat off");
    } catch (error) {
      notifyError(error, {
        action: "set-recurrence",
        fallback: "Could not update the repeat rule",
      });
    }
  };

  const saveTaskTemplateHandler = async () => {
    boardCloseHandler();
    if (!inViewObject.taskId) return;
    try {
      await postJson("/api/task-templates", { taskId: inViewObject.taskId });
      toast.success("Saved as template");
    } catch (error) {
      notifyError(error, {
        action: "save-task-template",
        fallback: "Could not save the template",
      });
    }
  };

  const openTaskTemplateHandler = (option: PickerOption) => {
    const opened = openTaskTemplateDraft(
      option.id,
      taskTemplatePickerForCurrentProject.templates,
      taskTemplatePickerForCurrentProject.context,
      (duplicate) =>
        toggleCreateTaskGlobally(undefined, undefined, duplicate),
    );
    if (!opened) {
      notifyError(new Error("Could not find an open column for this task"), {
        action: "open-task-template",
        fallback: "Could not find an open column for this task",
        bucket: "user",
      });
      boardCloseHandler();
      return;
    }

    boardCloseHandler();
  };

  const generateStatusUpdateHandler = async () => {
    boardCloseHandler();
    if (!_currentProject?.id) return;
    const pending = toast.loading("Writing the status update…");
    try {
      const data = await postJson<{ url?: string }>("/api/reports/status-update", {
        projectId: _currentProject.id,
      });
      toast.dismiss(pending);
      toast.success("Status update ready");
      if (data?.url) router.push(data.url);
    } catch (error) {
      toast.dismiss(pending);
      notifyError(error, {
        action: "generate-status-update",
        fallback: "Could not generate the status update",
      });
    }
  };

  const toggleStalenessHandler = async () => {
    if (!_currentProject) return boardCloseHandler();

    const enabled = !_currentProject.stalenessEnabled;
    const updateProject = (project: IProject) =>
      project.id === _currentProject.id
        ? { ...project, stalenessEnabled: enabled }
        : project;

    try {
      await postJson("/api/projects/staleness", {
        projectId: _currentProject.id,
        enabled,
      });
      setCurrentProject((project) => (project ? updateProject(project) : project));
      queryClient.setQueryData<IProjectsAll>(["projectsAll"], (current) =>
        current
          ? { ...current, updatedProjects: current.updatedProjects.map(updateProject) }
          : current
      );
      queryClient.setQueryData<IProject[]>(["projectsAllMinimal"], (current) =>
        current?.map(updateProject)
      );
      toast.success(`Staleness turned ${enabled ? "on" : "off"}`);
    } catch (error) {
      notifyError(error, {
        action: "toggle-staleness",
        fallback: "Unable to update staleness",
      });
    } finally {
      boardCloseHandler();
    }
  };

  const toggleAutoArchiveHandler = async () => {
    if (!_currentProject) return boardCloseHandler();

    const enabled = _currentProject.autoArchiveAfterDays == null;
    const updateProject = (project: IProject) =>
      project.id === _currentProject.id
        ? { ...project, autoArchiveAfterDays: enabled ? 180 : null }
        : project;

    try {
      await postJson("/api/projects/auto-archive", {
        projectId: _currentProject.id,
        enabled,
      });
      setCurrentProject((project) => (project ? updateProject(project) : project));
      queryClient.setQueryData<IProjectsAll>(["projectsAll"], (current) =>
        current
          ? { ...current, updatedProjects: current.updatedProjects.map(updateProject) }
          : current
      );
      queryClient.setQueryData<IProject[]>(["projectsAllMinimal"], (current) =>
        current?.map(updateProject)
      );
      toast.success(
        enabled
          ? "Auto-archive on: tasks idle for 6 months get archived"
          : "Auto-archive turned off"
      );
    } catch (error) {
      notifyError(error, {
        action: "toggle-auto-archive",
        fallback: "Unable to update auto-archive",
      });
    } finally {
      boardCloseHandler();
    }
  };

  const updateAutoAssignHandler = async (
    sectionId: number,
    {
      autoAssignUserId,
      autoAssignAgentId,
    }: {
      autoAssignUserId: number | null;
      autoAssignAgentId: string | null;
    },
  ) => {
    if (!_currentProject) return boardCloseHandler();

    const updateSections = (sections?: ISection[]) =>
      sections?.map((section) =>
        (section.id ?? section.sectionId) === sectionId
          ? { ...section, autoAssignUserId, autoAssignAgentId }
          : section
      );
    const updateProject = (project: IProject) =>
      project.id === _currentProject.id
        ? {
            ...project,
            section: updateSections(project.section),
            sections: updateSections(project.sections) ?? project.sections,
            filteredSections:
              updateSections(project.filteredSections) ?? project.filteredSections,
          }
        : project;

    try {
      await postJson("/api/sections/auto-assign", {
        sectionId,
        autoAssignUserId,
        autoAssignAgentId,
      });
      setCurrentProject((project) => (project ? updateProject(project) : project));
      queryClient.setQueryData<IProjectsAll>(["projectsAll"], (current) =>
        current
          ? { ...current, updatedProjects: current.updatedProjects.map(updateProject) }
          : current
      );
      queryClient.setQueryData<IProject[]>(["projectsAllMinimal"], (current) =>
        current?.map(updateProject)
      );
      toast.success(
        autoAssignUserId == null && autoAssignAgentId == null
          ? "Column auto-assign cleared"
          : "Column auto-assign updated"
      );
    } catch (error) {
      notifyError(error, {
        action: "update-column-auto-assign",
        fallback: "Unable to update column auto-assign",
      });
    } finally {
      boardCloseHandler();
    }
  };

  const toggleStalenessViewHandler = async () => {
    if (!_currentProject) return boardCloseHandler();

    const next = !getActiveStalenessFromProject(_currentProject);
    try {
      const persisted = await saveStalenessToViewAPI(_currentProject, next);
      if (persisted === "none") {
        await postJson("/api/projects/staleness", {
          projectId: _currentProject.id,
          enabled: next,
        });
      }
      await queryClient.refetchQueries({ queryKey: ["projectsAll"] });
      await queryClient.refetchQueries({ queryKey: ["projectsAllMinimal"] });
      if (boardLayout === "table") {
        setTableVisibleColumns((visible) => setTableStalenessColumns(visible, next));
      }
      toast.success(`Staleness ${next ? "shown" : "hidden"} on this view`);
    } catch (error) {
      notifyError(error, {
        action: "toggle-staleness-view",
        fallback: "Unable to update staleness for this view",
      });
    } finally {
      boardCloseHandler();
    }
  };

  const sortByStalenessHandler = async (
    mode: "TimeInColumn" | "TimeWithoutComment"
  ) => {
    if (!_currentProject) return boardCloseHandler();

    try {
      await setBoardSortingViewAndReturn(
        _currentProject,
        mode,
        "Descending",
        getActiveSortingStackFromProject(_currentProject)
      );
      await queryClient.refetchQueries({ queryKey: ["projectsAll"] });
      router.refresh();
    } catch (error) {
      notifyError(error, {
        action: "sort-board-by-staleness",
        fallback: "Unable to sort this board",
      });
    } finally {
      boardCloseHandler();
    }
  };

  const acceptTaskHandler = async () => {
    const taskId = inViewObject.taskId;
    const sourceSectionId = inViewObject.sectionId;

    if (!taskId || !sourceSectionId || !_currentProject) {
      notifyError(new Error("Unable to find this task on the board"), {
        action: "accept-task",
        fallback: "Unable to find this task on the board",
        bucket: "user",
      });
      boardCloseHandler();
      return;
    }

    const destinationSection = getAcceptDestination(
      _currentProject.section ?? _currentProject.sections ?? [],
      sourceSectionId
    );
    const destinationSectionId =
      destinationSection?.sectionId ?? destinationSection?.id;

    if (!destinationSection || !destinationSectionId) {
      notifyError(new Error("No later column is available for this task"), {
        action: "accept-task",
        fallback: "No later column is available for this task",
        bucket: "user",
      });
      boardCloseHandler();
      return;
    }

    try {
      if (callbackHandler) {
        await callbackHandler(destinationSection, "AcceptTask");
      } else {
        await putJson("/api/tasks/moveTask", {
          projectId: _currentProject.id,
          taskId,
          section_title: destinationSection.section_title,
          sectionId: destinationSectionId,
        });
        if (!destinationSection.visibility) {
          await removeFromListWithStatus(
            sourceSectionId,
            inViewObject.taskProjectId ?? _currentProject.id,
            taskId,
            "Move"
          );
          setActiveItem(null);
        } else {
          await moveItem({
            destinationSectionId,
            itemId: taskId,
            sourceSectionId,
          });
        }
      }
    } catch (error) {
      notifyError(error, {
        action: "accept-task",
        fallback: "Unable to accept task",
      });
    } finally {
      boardCloseHandler();
    }
  };
  return {
  setRecurrenceHandler, saveTaskTemplateHandler, openTaskTemplateHandler, generateStatusUpdateHandler, toggleStalenessHandler,
  toggleAutoArchiveHandler, updateAutoAssignHandler, toggleStalenessViewHandler, sortByStalenessHandler, acceptTaskHandler,
  };
}
