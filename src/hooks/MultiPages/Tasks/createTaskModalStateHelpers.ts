import type { IForm, IParentTask, TDefaultEditFocus, TFormKey, TSectionPayload } from "@/models/CreateTaskModalModels/model";
import type { IProject, ITask } from "@/models/model";
import { getActiveFiltersFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { getNewTaskViewDefaults } from "@/utils/helperFunctions/Views/NewTaskViewDefaults";
import { normalizeCreateTaskFormDate } from "@/lib/createTaskFormDate";

type CreateTaskModal = { duplicate?: any; column_payload?: TSectionPayload; defaultEditFocus?: TDefaultEditFocus };
export interface IProccessed {
  description: String;
  urlsToAdd: any[];
  relationsToAdd: any;
}

export const descriptionText = (description: string) => {
  if (typeof DOMParser === "undefined") {
    return description.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  }
  return new DOMParser()
    .parseFromString(description, "text/html")
    .body.textContent?.replace(/\s+/g, " ")
    .trim() ?? "";
};

export const canShowGuestWriterIntro = (createTaskModal: CreateTaskModal) =>
  !createTaskModal.defaultEditFocus?.defaultEditMode &&
  !createTaskModal.duplicate &&
  !createTaskModal.column_payload?.createTaskFromComment &&
  !createTaskModal.column_payload?.prefilledTitle &&
  !createTaskModal.column_payload?.prefilledDescription;

export const createDefaultFormValues = (createTaskModal: CreateTaskModal, _currentProject: IProject | null | undefined): IForm => {
  const viewProject =
    createTaskModal.column_payload?.projectId !== undefined &&
    createTaskModal.column_payload.projectId !== _currentProject?.id
      ? undefined : _currentProject;
  const viewDefaults = getNewTaskViewDefaults(getActiveFiltersFromProject(viewProject));
  return {
    title: createTaskModal.duplicate?.title ?? createTaskModal.column_payload?.prefilledTitle ?? "",
    description: createTaskModal.duplicate?.description ?? createTaskModal.column_payload?.prefilledDescription ?? "<p></p>",
    assignees: !createTaskModal.duplicate ? createTaskModal.column_payload?.assignees ?? viewDefaults.assignees : [],
    attachments: createTaskModal.column_payload?.prefilledAttachments?.map((attachment: any) => attachment) ?? [],
    status: createTaskModal.duplicate
      ? { sectionId: createTaskModal.duplicate?.sectionId, sectionTitle: createTaskModal.duplicate?.section, position: "top" }
      : createTaskModal.column_payload!,
    priority: createTaskModal.duplicate?.priority ?? createTaskModal.column_payload?.priority ??
      (!createTaskModal.duplicate ? viewDefaults.priority : undefined),
    estimate: createTaskModal.duplicate?.estimate ??
      (!createTaskModal.duplicate ? createTaskModal.column_payload?.estimate ?? viewDefaults.estimate : undefined),
    dueDate: normalizeCreateTaskFormDate(createTaskModal.column_payload?.prefilledDueDate),
    startDate: undefined,
    tags: createTaskModal.duplicate?.taskLabels.map((taskLabel: any) => taskLabel.label) ?? viewDefaults.tags,
    currentProject: _currentProject ?? undefined,
  };
};

export const getDefaultViewFieldOwnership = (createTaskModal: CreateTaskModal) => ({
  assignees: !!createTaskModal.duplicate || createTaskModal.column_payload?.assignees !== undefined,
  priority: !!createTaskModal.duplicate || createTaskModal.column_payload?.priority !== undefined,
  estimate: !!createTaskModal.duplicate || createTaskModal.column_payload?.estimate !== undefined,
  tags: !!createTaskModal.duplicate,
});

export const copyOpeningViewDefaults = (defaultFormValues: IForm): IForm => ({
  ...defaultFormValues,
  assignees: [...defaultFormValues.assignees],
  tags: defaultFormValues.tags?.slice(),
});

export const getProjectViewFields = (formValuesRef: { current: IForm }, editedViewFieldsRef: { current: Partial<Record<TFormKey, boolean>> }, boardChanged: boolean, viewDefaults: ReturnType<typeof getNewTaskViewDefaults>) => ({
  assignees: editedViewFieldsRef.current.assignees || (!boardChanged && formValuesRef.current.assignees.length > 0)
    ? formValuesRef.current.assignees : viewDefaults.assignees,
  priority: editedViewFieldsRef.current.priority
    ? formValuesRef.current.priority
    : boardChanged ? viewDefaults.priority : formValuesRef.current.priority ?? viewDefaults.priority,
  estimate: editedViewFieldsRef.current.estimate
    ? formValuesRef.current.estimate
    : boardChanged ? viewDefaults.estimate : formValuesRef.current.estimate ?? viewDefaults.estimate,
});

export const hasFormChanges = (currentFormValues: IForm, openingDefaults: IForm, defaultFormValues: IForm) => !(
  currentFormValues.assignees.length === openingDefaults.assignees.length &&
  currentFormValues.assignees.every(assignee => openingDefaults.assignees.some(value => value.id === assignee.id)) &&
  currentFormValues.priority?.priority_index === openingDefaults.priority?.priority_index &&
  currentFormValues.estimate?.estimate_index === openingDefaults.estimate?.estimate_index &&
  (currentFormValues.tags?.length ?? 0) === (openingDefaults.tags?.length ?? 0) &&
  (currentFormValues.tags ?? []).every(tag => openingDefaults.tags?.some(value => value.id === tag.id)) &&
  currentFormValues.attachments.length === 0 &&
  currentFormValues.description?.replace(/(<p><\/p>)+/g, "") === "" &&
  currentFormValues.title.trim().length === 0 &&
  !currentFormValues.dueDate && !currentFormValues.startDate &&
  currentFormValues.status?.sectionId === defaultFormValues.status?.sectionId
);

export const buildCreateTaskPayload = (formValuesAtSave: IForm, userId: number, processed: IProccessed, titleOverride?: string, parentTaskInfo?: IParentTask, createTaskFromComment?: TSectionPayload["createTaskFromComment"]) => ({
  userId,
  projectId: formValuesAtSave.currentProject!.id,
  projectIdentifier: formValuesAtSave.currentProject!.uniqueIdentifier ?? "TASK",
  title: titleOverride ?? formValuesAtSave.title ?? "",
  ranking: formValuesAtSave.status?.ranking,
  sectionId: formValuesAtSave.status?.sectionId!,
  section_title: formValuesAtSave.status?.sectionTitle!,
  priority: formValuesAtSave.priority,
  estimate: formValuesAtSave.estimate,
  dueDate: formValuesAtSave.dueDate,
  startDate: formValuesAtSave.startDate,
  tags: formValuesAtSave.tags,
  parentTask: parentTaskInfo,
  assignees: formValuesAtSave.assignees,
  createTaskFromComment,
  ...processed,
});

export const buildProcessedPayload = (result: { html: string; urls: any[]; relations: any }, AttachmentUrls: any[]) => {
  const updatedURLs = result.urls.map((url: any) => ({ ...url }));
  return {
    description: result.html,
    urlsToAdd: [...updatedURLs, ...AttachmentUrls],
    relationsToAdd: result.relations,
  };
};

export const buildFollowerPayloads = (result: any, task: ITask) => {
  const uniquePostFollowerBody = result.PostFollowerBody.filter(
    (x: any, index: number, self: any[]) => index === self.findIndex((y: any) => y.userId === x.userId)
  );
  return uniquePostFollowerBody.map((follower: any) => ({ ...follower, currentTaskId: task.id }));
};

export const buildTaskWriterSnapshot = (form: IForm, draft: object) => ({
  ...form,
  ...Object.fromEntries(
    Object.entries(draft).filter(
      ([, value]) => value !== undefined && value !== null && value !== "",
    ),
  ),
});

type FollowRequests = {
  notify: (url: string, body: unknown) => Promise<{ status: number }>;
  send: (url: string, body: unknown) => Promise<unknown>;
};

type TaskWithRelations = ITask & { relatedTasks?: { json?: { targetTask?: { id?: number } }[] } };

export const processTaskFollowers = (
  result: any,
  task: ITask,
  assignees: IForm["assignees"],
  currentUser: any,
  requests: FollowRequests,
) => {
  buildFollowerPayloads(result, task).forEach((follower: any) => {
    if (assignees.some((assignee) => assignee.id === follower.userId)) return;
    void sendTaskFollower(follower.userId, task, currentUser, requests);
  });
};

export const sendTaskFollower = async (
  userId: number,
  task: ITask,
  currentUser: any,
  requests: FollowRequests,
) => {
  if (parseInt(task.userId as string) === userId) return;
  const taskLink = `${process.env.NEXT_PUBLIC_BASEURL}/detail/project-${task.projectId}/${task.uniqueIndex}`;
  try {
    const { status } = await requests.notify("/api/follower/createFollower", {
      userId,
      taskId: task.id,
      mentionById: currentUser?.id,
    });
    if (status !== 200) return;
    try {
      await requests.send("/api/notifications/sendEmailToFollower", {
        receiver: userId,
        sender: currentUser?.displayName,
        taskTitle: task?.title,
        taskLink,
        taskId: task?.id,
      });
    } catch (error) {
      console.log(error);
    }
  } catch (error) {
    console.log(error);
  }
};

export const sendTaskFollowerMention = async (
  agentId: string,
  taskId: number,
  mentionById: number,
  requests: FollowRequests,
) => {
  try {
    await requests.send("/api/follower/createFollower", {
      agentId,
      taskId,
      mentionById,
    });
  } catch (error) {
    console.log(error);
  }
};

export const buildHyperMentionTaskCreateRequest = (
  result: any,
  task: TaskWithRelations,
  formValuesAtSave: IForm,
  currentUser: any,
  selection: { model: string; source: string },
) => ({
  ownerId: task.userId,
  projectId: task.project?.id ?? -1,
  teamId: task.project?.teamId ?? "-1",
  text: result.html,
  currentUser: currentUser ?? undefined,
  teamTitle: task.project?.team?.title ?? "",
  taskIds: [
    task.id,
    task.parentTask?.id,
    ...(task.relatedTasks?.json || []).flatMap((item) => item.targetTask?.id),
  ].filter(Boolean),
  sourceSelected: result.hyperMention.modelSource ?? selection.source,
  modelSelected: result.hyperMention.modelOptionId ?? selection.model,
  modelOptionId: result.hyperMention.modelOptionId,
  modelMentionLabel: result.hyperMention.modelLabel,
  attachments: formValuesAtSave.attachments,
  taskDescription: result.html,
  taskTitle: task.title,
});
