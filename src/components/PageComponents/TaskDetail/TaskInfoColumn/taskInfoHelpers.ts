import type { LabelResponse } from "@/lib/api/contracts/taskWrites";
import { addFieldOptions, filledRightColumnFields, type CustomFieldValueEdits, type RightColumnFieldValues } from "@/lib/taskDetail/rightColumnFields";
import type { ICustomField, ICustomFieldValue } from "@/lib/taskDetail/taskInfoRail";
import type { IAssignees, ICycle, ISection, ITask, ITaskLabel, IUser } from "@/models/model";
import { type BrandedAssignees, splitAssignees } from "@/lib/assignees";
import { postJsonWithResponse } from "@/lib/httpClient";
import { EstimateConstants } from "@/lib/constants/constants";
import { daysSince, stalenessLevel } from "@/lib/staleness";
import { WAITING_ON_OVERDUE_MS } from "@/lib/waitingOn";

export interface CustomFieldRowProps {
  field: ICustomField;
  existing: ICustomFieldValue | null;
  taskId: number;
  startEditing?: boolean;
  onSaved?: (fieldId: number | string, value: string) => void;
  onEditEnded?: (fieldId: number | string, savedValue: string) => void;
}

export interface ITaskInfoContainer {
  dynamicTopValue: number;
  toggleModal: (_assignees?: IAssignees[]) => void;
  showAssignModal: boolean;
  slugs: string[];
  _parsedTask: ITask;
  sectionsForProjectTQ: any;
  toggleMoveModal: () => void;
  moveTaskToNextColumn(sectionToMoveTo: ISection): Promise<void>;
  toggleDueDate: (refresh?: boolean) => void;
  toggleMoveToBoardModal: () => void;
  togglePriorityModal: (refresh?: boolean) => void;
  toggleEstimateModal: (refresh?: boolean) => void;
  estimate_: any;
  priority_: any;
  toggleLabelModal: (taskLabels?: LabelResponse, refresh?: boolean, shouldCloseOnUpdate?: boolean) => void;
  labelsFromTQ: any;
  currentTask: ITask & {
    customFieldValues?: ICustomFieldValue[];
    project?: ITask["project"] & { customFields?: ICustomField[] };
  };
  removeRelationHandler: (relationId: number) => Promise<void>;
  followers: any[];
  updateWaitingOn: (fields: {
    waitingOnUserId: number | null;
    waitingOnSetById: number | null;
    waitingOnSetAt: string | null;
  }) => void;
  updateCycle: (cycle: ICycle | null) => void;
}

export type TaskInfoCurrentTask = ITaskInfoContainer["currentTask"];
export type RelationDirection = "from" | "to";

export const getRelationSectionTitle = (relationType: string, direction: RelationDirection) => {
  if (relationType === "BlockedBy") return direction === "from" ? "Blocked by" : "Blocks";
  if (relationType === "BlockedTo") return direction === "from" ? "Blocks" : "Blocked by";
  if (relationType === "Duplicate") return direction === "from" ? "Duplicate of" : "Duplicate";
  return "Related";
};

const RELATION_SECTION_TITLES = ["Blocked by", "Blocks", "Duplicate of", "Duplicate", "Related"];

export function buildRelationSections(currentTask: TaskInfoCurrentTask) {
  const items = [
    ...(currentTask.relatedFromTasks ?? []).map((relation) => ({
      relation,
      task: relation.targetTask,
      title: getRelationSectionTitle(String(relation.relationType), "from"),
    })),
    ...(currentTask.relatedToTasks ?? []).map((relation) => ({
      relation,
      task: relation.sourceTask,
      title: getRelationSectionTitle(String(relation.relationType), "to"),
    })),
  ];
  return RELATION_SECTION_TITLES.map((title) => ({
    title,
    items: items.filter((item) => item.title === title),
  })).filter((section) => section.items.length > 0);
}

export function buildRightColumnFields({
  task,
  labelsFromTQ,
  priority,
  size,
  customEdits,
}: {
  task: TaskInfoCurrentTask;
  labelsFromTQ: ITaskInfoContainer["labelsFromTQ"];
  priority: ITaskInfoContainer["priority_"];
  size: string | undefined;
  customEdits: CustomFieldValueEdits;
}) {
  const { humanAssignees, agentAssignees } = splitAssignees(task.assignees as BrandedAssignees | undefined);
  const values: RightColumnFieldValues = {
    assigneeCount: humanAssignees.length,
    agentCount: agentAssignees.length,
    dueDate: task.dueDate,
    cyclesEnabled: Boolean(task.project?.cyclesEnabled),
    cycle: task.cycle,
    priority,
    size,
    tagValues: (labelsFromTQ ?? []).map((taskLabel: ITaskLabel) => taskLabel.label?.value),
  };
  return {
    filled: filledRightColumnFields(values),
    emptyFieldOptions: addFieldOptions(values, task.project?.customFields ?? [], task.customFieldValues, customEdits),
  };
}

export const estimateSizeLabel = (estimate: { estimate_index?: number } | null | undefined) =>
  estimate
    ? EstimateConstants.find((option) => option.estimate_index === estimate.estimate_index)
        ?.estimate_full_value
    : undefined;

export const placeBelowTitle = (measuredTitleHeight: number) => {
  const titleHeight = measuredTitleHeight ? `${measuredTitleHeight}px` : "var(--ticket-title-h, 0px)";
  return { top: `calc(${titleHeight} + 16px)`, maxHeight: `calc(100dvh - ${titleHeight} - 32px)` };
};

export function resolveWaitingOnUser(
  membersAndOwner: { owner?: IUser | null; members?: { user: IUser }[] | null } | null | undefined,
  waitingOnUserId: number | null | undefined,
  sentWithTask?: ITask["waitingOnUser"]
) {
  const users: IUser[] = [
    ...(membersAndOwner?.owner ? [membersAndOwner.owner] : []),
    ...(membersAndOwner?.members ?? []).map((member) => member.user),
  ];
  return users.find((user) => user.id === waitingOnUserId)
    ?? (sentWithTask?.id === waitingOnUserId ? sentWithTask : undefined);
}

export function deriveStaleness(currentTask: TaskInfoCurrentTask, now: number) {
  const inColumnDays = daysSince(currentTask.sectionChangedAt ?? currentTask.createdAt, now);
  const lastCommentDays = daysSince(currentTask.lastCommentAt, now);
  const onBoardDays = daysSince(currentTask.createdAt, now);
  const commentDays = lastCommentDays ?? onBoardDays;
  const staleLevel = stalenessLevel(Math.max(inColumnDays ?? 0, commentDays ?? 0), {
    warnDays: currentTask.project?.staleWarnDays,
    hotDays: currentTask.project?.staleHotDays,
  });
  return { inColumnDays, lastCommentDays, onBoardDays, staleLevel };
}

export const clearWaitingOnPersonRequest = ({ taskId }: { taskId: number }) =>
  postJsonWithResponse("/api/tasks/waiting-on", { taskId, userId: null });

export const isWaitingOnOverdue = (waitingOnSetAt: string | null | undefined, now: number) =>
  waitingOnSetAt ? now - new Date(waitingOnSetAt).getTime() > WAITING_ON_OVERDUE_MS : false;

export const saveCustomFieldValueRequest = ({ fieldId, taskId, value }: { fieldId: number; taskId: number; value: string }) =>
  postJsonWithResponse("/api/customFields/value", { fieldId, taskId, value });
