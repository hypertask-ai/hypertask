import type { Prisma } from "@prisma/client";
import { PRIVATE_AGENT_DISPLAY_NAME } from "@/lib/agents/publicAgent";
import type { AgentId, TaskId } from "@/lib/ids";

const personSelect = {
  displayName: true,
  photoURL: true,
} satisfies Prisma.UserSelect;

const attachmentSelect = {
  id: true,
  createdAt: true,
  fileType: true,
  fileSource: true,
  fileName: true,
  fileSize: true,
} satisfies Prisma.AttachmentSelect;

export const publicSharedTaskSelect = {
  id: true,
  shareType: true,
  projectId: true,
  expired: true,
  expiredAt: true,
  task: {
    select: {
      id: true,
      uniqueIndex: true,
      ticketNumber: true,
      title: true,
      section: true,
      status: true,
      projectId: true,
      createdAt: true,
      dueDate: true,
      project: { select: { id: true, name: true, title: true } },
      user: { select: personSelect },
      description_: {
        select: {
          id: true,
          content: true,
          attachments: { select: attachmentSelect },
        },
      },
      priority: { select: { priority_index: true, Priority_Value: true } },
      estimate: { select: { estimate_index: true, estimate_value: true } },
      Task_Summary: {
        select: { content: true },
        take: 1,
        orderBy: { createdAt: "desc" },
      },
      subTasks: {
        where: { status: { not: "Deleted" } },
        select: { projectId: true, ticketNumber: true, title: true, status: true },
        orderBy: { createdAt: "asc" },
      },
      parentTask: {
        select: { projectId: true, ticketNumber: true, title: true },
      },
    },
  },
} satisfies Prisma.TaskSharingSelect;

export type SharedTaskRecord = Prisma.TaskSharingGetPayload<{
  select: typeof publicSharedTaskSelect;
}>;

type PersonSource = { displayName: string | null; photoURL: string | null };
type AttachmentSource<CreatedAt> = Omit<
  Prisma.AttachmentGetPayload<{ select: typeof attachmentSelect }>,
  "createdAt"
> & { createdAt: CreatedAt };

const toPublicPerson = ({ displayName, photoURL }: PersonSource) => ({
  id: null,
  displayName,
  photoURL,
});

const toPublicAttachment = ({
  id,
  createdAt,
  fileType,
  fileSource,
  fileName,
  fileSize,
}: AttachmentSource<Date | string>) => ({ id, createdAt, fileType, fileSource, fileName, fileSize });

export const toPublicSharedTask = ({ task, ...share }: SharedTaskRecord) => ({
  id: share.id,
  shareType: share.shareType,
  projectId: share.projectId,
  expired: share.expired,
  expiredAt: share.expiredAt,
  task: {
    id: task.id,
    uniqueIndex: task.uniqueIndex,
    ticketNumber: task.ticketNumber,
    title: task.title,
    section: task.section,
    status: task.status,
    projectId: task.projectId,
    createdAt: task.createdAt,
    dueDate: task.dueDate,
    project: {
      id: task.project.id,
      name: task.project.name,
      title: task.project.title,
    },
    user: toPublicPerson(task.user),
    description_: task.description_ && {
      id: task.description_.id,
      content: task.description_.content,
      attachments: task.description_.attachments.map(toPublicAttachment),
    },
    priority: task.priority && {
      priority_index: task.priority.priority_index,
      Priority_Value: task.priority.Priority_Value,
    },
    estimate: task.estimate && {
      estimate_index: task.estimate.estimate_index,
      estimate_value: task.estimate.estimate_value,
    },
    Task_Summary: task.Task_Summary.map(({ content }) => ({ content })),
    subTasks: task.subTasks.map(({ ticketNumber, title, status }) => ({
      ticketNumber,
      title,
      status,
    })),
    parentTask: task.parentTask && {
      ticketNumber: task.parentTask.ticketNumber,
      title: task.parentTask.title,
    },
  },
});

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const stringOrNull = (value: unknown) => (typeof value === "string" ? value : null);

const pickScalars = (source: JsonRecord, keys: readonly string[]): JsonRecord =>
  Object.fromEntries(
    keys
      .filter((key) => key in source && (source[key] === null || typeof source[key] !== "object"))
      .map((key) => [key, source[key]]),
  );

const toPublicActivityPerson = (value: JsonRecord) => {
  const profile = isRecord(value.user) ? value.user : value;
  const person = toPublicPerson({
    displayName: stringOrNull(value.displayName) ?? stringOrNull(profile.displayName),
    photoURL: stringOrNull(profile.photoURL),
  });
  return { ...person, user: person };
};

const toPublicActivityAgent = () => ({
  displayName: PRIVATE_AGENT_DISPLAY_NAME,
  photoURL: null,
});

const toPublicActivitySection = (value: JsonRecord) => pickScalars(value, ["sectionTitle"]);

const toPublicActivityLevel = (nestedKey: "priority" | "estimate", keys: readonly string[]) => (value: JsonRecord) => {
  const nested = value[nestedKey];
  return {
    ...pickScalars(value, keys),
    ...(nested === undefined ? {} : { [nestedKey]: isRecord(nested) ? pickScalars(nested, keys) : null }),
  };
};

const toPublicActivityPriority = toPublicActivityLevel("priority", ["priority_index", "Priority_Value"]);
const toPublicActivityEstimate = toPublicActivityLevel("estimate", ["estimate_index", "estimate_value"]);

const activityScalarKeys = [
  "toDueDate",
  "fromDueDate",
  "newStatus",
  "updatedStatus",
  "statusFlipCount",
  "waitingOnDisplayName",
  "blockerCleared",
  "reason",
  "action",
  "text",
] as const;

const activityRecordProjections: Readonly<Record<string, (value: JsonRecord) => JsonRecord>> = {
  fromUser: toPublicActivityPerson,
  toUser: toPublicActivityPerson,
  fromAgent: toPublicActivityAgent,
  toAgent: toPublicActivityAgent,
  fromSection: toPublicActivitySection,
  toSection: toPublicActivitySection,
  currentSection: toPublicActivitySection,
  fromPriority: toPublicActivityPriority,
  toPriority: toPublicActivityPriority,
  fromEstimate: toPublicActivityEstimate,
  toEstimate: toPublicActivityEstimate,
  toLabel: (value) => ({
    label: isRecord(value.label) ? pickScalars(value.label, ["value"]) : null,
  }),
  pullRequest: (value) => pickScalars(value, ["url", "number", "displayState"]),
};

const isSelfAssignment = (data: JsonRecord) => {
  if (typeof data.isSelfAssignment === "boolean") return data.isSelfAssignment;
  if (isRecord(data.fromAgent) || isRecord(data.toAgent)) return false;
  return isRecord(data.fromUser) && isRecord(data.toUser) && data.fromUser.userId === data.toUser.userId;
};

export const toPublicSharedActivity = (activity: unknown) => {
  if (!isRecord(activity)) return null;
  const data = isRecord(activity.data) ? activity.data : {};
  const records = Object.entries(activityRecordProjections).flatMap(([key, project]) => {
    const value = data[key];
    return isRecord(value) ? [[key, project(value)] as const] : [];
  });
  return {
    ...pickScalars(activity, ["type", "status"]),
    data: {
      ...pickScalars(data, activityScalarKeys),
      ...Object.fromEntries(records),
      ...(activity.type === "TaskAssigned" ? { isSelfAssignment: isSelfAssignment(data) } : {}),
    },
  };
};

type SharedReactionRow = {
  emoji: string;
  count: number;
  unified: string;
  users: PersonSource[];
};

export type SharedCommentRow = {
  id: number;
  text: string;
  taskId: TaskId | number;
  createdAt: Date;
  activity: unknown;
  agentId: AgentId | string | null;
  agentDisplayName: string | null;
  reactions: SharedReactionRow[] | null;
  attachments: AttachmentSource<string>[] | null;
  creator: PersonSource | null;
  agent: { id: string; displayName: string; photoURL: string | null } | null;
};

export const toPublicSharedComment = (comment: Omit<SharedCommentRow, "agentId" | "agent">) => ({
  id: comment.id,
  text: comment.text,
  taskId: comment.taskId,
  createdAt: comment.createdAt,
  activity: toPublicSharedActivity(comment.activity),
  agentId: null,
  agent: null,
  agentDisplayName: comment.agentDisplayName ? PRIVATE_AGENT_DISPLAY_NAME : null,
  creator: comment.agentDisplayName
    ? toPublicPerson({ displayName: null, photoURL: null })
    : comment.creator && toPublicPerson(comment.creator),
  attachments: comment.attachments?.map(toPublicAttachment) ?? null,
  reactions:
    comment.reactions?.map(({ emoji, count, unified, users }) => ({
      emoji,
      count,
      unified,
      users: users.map(toPublicPerson),
    })) ?? null,
});
