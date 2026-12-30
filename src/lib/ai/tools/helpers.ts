import { mcpVisibleAgentSelect, mapVisibleMcpAgent } from "@/lib/mcp/agents";
import { Prisma } from "@prisma/client";
import type { Member } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { AgentId, ProjectId, TaskId, UserId } from "@/lib/ids";
import { resolveAgentTeamScope } from "@/lib/auth/agentTeamScope";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { type IUser } from "@/models/model";
import { PriorityConstants, EstimateConstants } from "@/lib/constants/constants";
import createPriorityActivity from "@/utils/controllers/activities/CreatePriorityActivity";
import createEstimateActivity from "@/utils/controllers/activities/createEstimateActivity";
import { mapTaskToMcpGetResponse as mapTaskToMcpGetResponseBase, mapTaskToDetail as mapTaskToDetailBase } from "@/lib/mcp/tasks/mappers";
import { overlayDurableAgentDisplayName } from "@/lib/agents/publicAgent";
import getMemberAndOwner from "@/utils/controllers/getMemberAndOwnerForBoard";
import { normalizeMime } from "@/lib/mcp/attachments/constants";
import { getViewUrl } from "@/utils/controllers/projects/views/viewsHelperAPIfunctions";
import { sanitizeBoardFilters } from "@/utils/helperFunctions/Views/BoardFilterSanitizer";

export const commentInclude = (userId: UserId, projectId: ProjectId) => ({
  creator: {
    select: {
      id: true,
      email: true,
      displayName: true,
    },
  },
  agent: {
    select: mcpVisibleAgentSelect(userId, projectId),
  },
  attachments: {
    select: {
      id: true,
      fileName: true,
      fileType: true,
      fileSize: true,
      fileSource: true,
    },
  },
  reactions: {
    where: {
      isDeleted: false,
    },
    select: {
      id: true,
      emoji: true,
      userId: true,
      agentId: true,
    },
  },
}) satisfies Prisma.CommentInclude;

export function sanitizeForJson<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, raw) =>
      typeof raw === "bigint" ? raw.toString() : raw
    )
  ) as T;
}

export async function getAccessibleProjectIds(userId: UserId) {
  const projects = await prisma.project.findMany({
    where: {
      status: "Normal",
      ...getProjectWhere(userId),
    },
    select: { id: true },
  });
  return projects.map((project) => project.id);
}

export async function assertAccessibleProject(userId: UserId, projectId: ProjectId) {
  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      status: "Normal",
      ...getProjectWhere(userId),
    },
    select: { id: true },
  });
  return Boolean(project);
}

export function buildActivityUser(userObj: {
  id: number;
  email?: string | null;
  displayName?: string | null;
  photoURL?: string | null;
}): IUser {
  return {
    id: userObj.id,
    email: userObj.email ?? undefined,
    displayName: userObj.displayName ?? undefined,
    photoURL: userObj.photoURL ?? undefined,
    uid: "",
    stripe_customer_id: "",
    joinedAt: new Date(),
    UserSettingId: "",
    UserSetting: {} as IUser["UserSetting"],
  };
}

export async function loadActingAgent(
  sessionId: string | undefined,
  userId: UserId
): Promise<{
  id: AgentId;
  displayName: string;
  prompt: string | null;
  modelOptionId: string | null;
  teamScope: AgentTokenTeamScope | null;
} | null> {
  if (!sessionId) return null;

  const session = await prisma.chatSession.findFirst({
    relationLoadStrategy: "join",
    where: { id: sessionId, userId },
    select: {
      agentId: true,
      agent: {
        select: {
          id: true,
          userId: true,
          runtimeType: true,
          revokedAt: true,
          displayName: true,
          prompt: true,
          modelOptionId: true,
          credentialTeamId: true,
          credentialTeamAccessBinding: true,
        },
      },
    },
  });
  if (!session?.agentId) return null;

  const agent = session.agent;
  if (!agent || agent.userId !== userId || agent.runtimeType !== "NATIVE" || agent.revokedAt !== null) {
    throw new Error("Agent not found or access denied");
  }
  const teamScope = await resolveAgentTeamScope(userId, agent);
  return { id: agent.id as AgentId, displayName: agent.displayName, prompt: agent.prompt, modelOptionId: agent.modelOptionId, teamScope };
}

export async function applyPriorityUpdate(
  taskId: TaskId,
  priorityValue: string,
  userId: UserId,
  activityUser: IUser,
  options: { onlyIfUnchangedDefault?: boolean } = {},
): Promise<{ error: string | null }> {
  const constant = PriorityConstants.find((p) => p.Priority_Value === priorityValue);
  if (!constant) return { error: `Invalid priority "${priorityValue}"` };

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    relationLoadStrategy: "join",
    select: { projectId: true, sectionId: true, priority: true },
  });
  if (!task) return { error: "Task not found" };

  if (options.onlyIfUnchangedDefault) {
    if (constant.priority_index === 0) return { error: null };
    const { count } = await prisma.priority.updateMany({
      where: { taskId, priority_index: 0 },
      data: {
        taskId,
        sectionId: task.sectionId ?? -1,
        projectId: task.projectId,
        addedByUserId: userId,
        priority_index: constant.priority_index,
        Priority_Value: constant.Priority_Value,
      },
    });
    if (count) await createPriorityActivity({
      userObj: activityUser,
      taskId,
      toPriority: { priority_index: constant.priority_index, Priority_Value: constant.Priority_Value },
      fromPriority: { priority_index: 0, Priority_Value: "No Priority" },
    });
    return { error: null };
  }

  if (constant.priority_index === 0) {
    if (task.priority) {
      await prisma.priority.deleteMany({ where: { taskId } });
      await createPriorityActivity({
        userObj: activityUser,
        taskId,
        toPriority: { priority_index: 0, Priority_Value: "No Priority" },
        fromPriority: {
          priority_index: task.priority.priority_index,
          Priority_Value: task.priority.Priority_Value,
        },
      });
    }
    return { error: null };
  }

  if (!task.priority) {
    const priority = await prisma.priority.create({
      data: {
        taskId,
        sectionId: task.sectionId ?? -1,
        projectId: task.projectId,
        addedByUserId: userId,
        priority_index: constant.priority_index,
        Priority_Value: constant.Priority_Value,
      },
    });
    await createPriorityActivity({
      userObj: activityUser,
      taskId,
      toPriority: {
        priority,
        priority_index: constant.priority_index,
        Priority_Value: constant.Priority_Value,
      },
    });
  } else if (task.priority.priority_index !== constant.priority_index) {
    const updated = await prisma.priority.update({
      where: { id: task.priority.id },
      data: {
        addedByUserId: userId,
        priority_index: constant.priority_index,
        Priority_Value: constant.Priority_Value,
      },
    });
    await createPriorityActivity({
      userObj: activityUser,
      taskId,
      toPriority: {
        priority: updated,
        priority_index: constant.priority_index,
        Priority_Value: constant.Priority_Value,
      },
      fromPriority: {
        priority: task.priority,
        priority_index: task.priority.priority_index,
        Priority_Value: task.priority.Priority_Value,
      },
    });
  }
  return { error: null };
}

export async function applyEstimateUpdate(
  taskId: TaskId,
  estimateIndex: number,
  userId: UserId,
  activityUser: IUser,
  options: { onlyIfUnchangedDefault?: boolean } = {},
): Promise<{ error: string | null }> {
  const constant = EstimateConstants.find(
    (estimate) => estimate.estimate_index === estimateIndex
  );
  if (!constant) return { error: `Invalid estimate "${estimateIndex}"` };

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    relationLoadStrategy: "join",
    select: { projectId: true, sectionId: true, estimate: true },
  });
  if (!task) return { error: "Task not found" };

  if (options.onlyIfUnchangedDefault) {
    if (constant.estimate_index === 0) return { error: null };
    const { count } = await prisma.estimate.updateMany({
      where: { taskId, estimate_index: 0 },
      data: {
        taskId,
        sectionId: task.sectionId ?? -1,
        projectId: task.projectId,
        addedByUserId: userId,
        estimate_index: constant.estimate_index,
        estimate_value: constant.estimate_value,
      },
    });
    if (count) await createEstimateActivity({
      fromUser: activityUser,
      taskId,
      toEstimate: { estimate_index: constant.estimate_index, estimate_value: constant.estimate_value },
      fromEstimate: { estimate_index: 0, estimate_value: "No size" },
    });
    return { error: null };
  }

  if (constant.estimate_index === 0) {
    if (task.estimate) await prisma.estimate.deleteMany({ where: { taskId } });
    return { error: null };
  }

  if (!task.estimate) {
    const estimate = await prisma.estimate.create({
      data: {
        taskId,
        sectionId: task.sectionId ?? -1,
        projectId: task.projectId,
        addedByUserId: userId,
        estimate_index: constant.estimate_index,
        estimate_value: constant.estimate_value,
      },
    });
    await createEstimateActivity({
      fromUser: activityUser,
      taskId,
      toEstimate: {
        estimate,
        estimate_index: constant.estimate_index,
        estimate_value: constant.estimate_value,
      },
    });
  } else if (task.estimate.estimate_index !== constant.estimate_index) {
    const updated = await prisma.estimate.update({
      where: { id: task.estimate.id },
      data: {
        addedByUserId: userId,
        estimate_index: constant.estimate_index,
        estimate_value: constant.estimate_value,
        updatedAt: new Date(),
      },
    });
    await createEstimateActivity({
      fromUser: activityUser,
      taskId,
      toEstimate: {
        estimate: updated,
        estimate_index: constant.estimate_index,
        estimate_value: constant.estimate_value,
      },
      fromEstimate: {
        estimate: task.estimate,
        estimate_index: task.estimate.estimate_index,
        estimate_value: task.estimate.estimate_value,
      },
    });
  }
  return { error: null };
}

export function normalizePriorityInput(priority?: string | string[]) {
  if (!priority) return undefined;
  return Array.isArray(priority) ? priority : [priority];
}

export function mapTaskToMcpGetResponse(task: any, userId: UserId) {
  const mapped = mapTaskToMcpGetResponseBase(task, userId);
  type TaskReference = { id: number } & Record<string, unknown>;
  const parentTask = (mapped as { parent_task?: TaskReference }).parent_task;
  const subTasks = (mapped as { sub_tasks?: TaskReference[] }).sub_tasks;

  return {
    ...mapped,
    task_id: task.id,
    parent_task: parentTask
      ? { ...parentTask, task_id: parentTask.id }
      : parentTask,
    sub_tasks: subTasks?.map((subTask) => ({
      ...subTask,
      task_id: subTask.id,
    })),
  };
}

export function mapTaskToDetail(task: any, userId: UserId) {
  return {
    ...mapTaskToDetailBase(task, userId),
    task_id: task.id,
  };
}

export function mapTaskSearchItem(task: any, userId: UserId) {
  const agent = mapVisibleMcpAgent(task.agent, userId, task.projectId);
  return {
    id: task.id,
    task_id: task.id,
    ticketNumber: task.ticketNumber || undefined,
    uniqueIndex: task.uniqueIndex,
    url: `/detail/project-${task.projectId}/${task.uniqueIndex}`,
    title: task.title,
    description: stripInlineDataUris(task.description),
    boardId: task.projectId,
    boardTitle: task.project.title || "",
    projectId: task.projectId,
    section: task.section,
    dueDate: task.dueDate?.toISOString() || undefined,
    createdAt: task.createdAt.toISOString(),
    ...(agent ? { agent } : {}),
  };
}

export const stripInlineDataUris = (html: string) =>
  typeof html === "string"
    ? html.replace(/\bdata:[^;,\s"')]+;base64,[A-Za-z0-9+/=]+/g, "[inline image]")
    : html;

export function mapCommentToResponse(comment: any, userId: UserId, projectId: ProjectId) {
  const agent = mapVisibleMcpAgent(comment.agent, userId, projectId);
  const hasAgentAttribution = Boolean(comment.agent || comment.agentDisplayName);
  const text = stripInlineDataUris(comment.text);
  return {
    id: comment.id,
    text,
    commentText: comment.commentText || text,
    createdAt: comment.createdAt.toISOString(),
    creatorId: comment.creatorId || undefined,
    creator: comment.creator
      ? {
        id: comment.creator.id,
        email: comment.creator.email,
        displayName: comment.creator.displayName || undefined,
      }
      : undefined,
    ...(agent ? { agent } : {}),
    ...(hasAgentAttribution
      ? { agent_display_name: agent?.displayName || "Private agent" }
      : {}),
    attachments: (comment.attachments ?? []).map((attachment: any) => ({
      id: attachment.id,
      fileName: attachment.fileName || "",
      fileType: attachment.fileType,
      fileSize: attachment.fileSize
        ? typeof attachment.fileSize === "string"
          ? parseInt(attachment.fileSize) || 0
          : attachment.fileSize
        : 0,
      fileSource: attachment.fileSource || "",
    })),
    reactions: (comment.reactions ?? []).map((reaction: any) => ({
      id: reaction.id,
      emoji: reaction.emoji,
      userId: reaction.userId,
      ...(reaction.agentId ? { isAgent: true } : {}),
    })),
  };
}

export function applyDurableCommentAttribution<T extends object>(
  mapped: T,
  comment: any,
  userId: UserId,
  projectId: ProjectId
): T {
  return overlayDurableAgentDisplayName(mapped, {
    hasAgentRow: Boolean(comment.agent),
    visibleAgent: mapVisibleMcpAgent(comment.agent, userId, projectId),
    storedDisplayName: comment.agentDisplayName,
  });
}

export function mapDraftToResponse(draft: any) {
  return {
    id: draft.id,
    taskId: draft.taskId,
    ticketNumber: draft.task?.ticketNumber || undefined,
    draftType: String(draft.type || "").toLowerCase(),
    text: draft.content || "",
    status: "Draft",
    updatedAt:
      draft.updatedAt instanceof Date ? draft.updatedAt.toISOString() : draft.updatedAt,
    createdBy: draft.user
      ? {
        id: draft.user.id,
        email: draft.user.email,
        displayName: draft.user.displayName || undefined,
      }
      : undefined,
  };
}

export function userHasProjectAccess(
  project: { ownerId?: number | null; members?: Pick<Member, "userId">[] } | null | undefined,
  userId: UserId
) {
  return Boolean(
    project &&
    (project.ownerId === userId ||
      project.members?.some((member) => member.userId === userId))
  );
}

export async function findDraftWithAccess(draftId: number, userId?: UserId) {
  return prisma.drafts.findUnique({
    where: { id: draftId },
    relationLoadStrategy: "join",
    include: {
      task: {
        select: {
          id: true,
          projectId: true,
          ticketNumber: true,
          project: {
            select: {
              ownerId: true,
              members: {
                ...(userId !== undefined ? { where: { userId }, take: 1 } : {}),
                select: { userId: true },
              },
            },
          },
        },
      },
      user: { select: { id: true, email: true, displayName: true } },
    },
  });
}

export async function validateMentionUsers(
  projectId: ProjectId,
  mentions:
    | {
      user_id: number;
      display_name: string;
    }[]
    | undefined
) {
  if (!mentions?.length) return null;
  return validateMentionUserIds(
    projectId,
    mentions.map((mention) => mention.user_id)
  );
}

export async function validateMentionUserIds(projectId: ProjectId, userIds: number[]) {
  if (userIds.length === 0) return null;
  const allowedMemberIds = await getMemberAndOwner(projectId);
  if (typeof allowedMemberIds === "string") {
    return "Could not resolve project members";
  }
  const allowedSet = new Set<number>(allowedMemberIds);
  const invalidUserIds = [...new Set(userIds)].filter((id) => !allowedSet.has(id));
  if (invalidUserIds.length > 0) {
    return `Mentioned user(s) ${invalidUserIds.join(", ")} are not members of this project.`;
  }
  return null;
}

export const CHAT_ATTACHMENT_EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "text/markdown": ".md",
  "text/plain": ".txt",
};

export function deriveChatAttachmentFilename(
  urlString: string,
  contentType: string,
  index: number
) {
  try {
    const lastSegment = new URL(urlString).pathname
      .split("/")
      .filter(Boolean)
      .pop();
    if (lastSegment) {
      const decoded = decodeURIComponent(lastSegment).trim();
      if (
        decoded &&
        decoded.length <= 255 &&
        !decoded.includes("/") &&
        !decoded.includes("\\") &&
        !decoded.includes("..")
      ) {
        return decoded;
      }
    }
  } catch (error) {
    console.warn("[aiToolHelpers] Could not derive the attachment filename", error instanceof Error ? error.name : "unknown");
  }

  return `attachment-${index + 1}${CHAT_ATTACHMENT_EXTENSION_BY_MIME[normalizeMime(contentType)] || ""
    }`;
}

export function isoDate(value: unknown) {
  return value instanceof Date ? value.toISOString() : value ?? undefined;
}

export function mapViewToResponse(view: any, projectView: any, includeSettings = false) {
  const response: Record<string, unknown> = {
    id: view.id,
    title: view.title || "",
    slug: view.slug ?? null,
    url:
      view.slug && projectView?.project?.id
        ? getViewUrl(projectView.project.id, view.slug)
        : null,
    visibility: view.visibility,
    createdAt: isoDate(view.createdAt),
    lastUsedAt: view.ViewLastUsed?.[0]?.lastUsedAt
      ? isoDate(view.ViewLastUsed[0].lastUsedAt)
      : isoDate(view.lastUsedAt),
    owner: view.owner
      ? {
        id: view.owner.id,
        email: view.owner.email,
        displayName: view.owner.displayName || undefined,
      }
      : undefined,
    project: projectView?.project
      ? {
        id: projectView.project.id,
        name: projectView.project.name,
        title: projectView.project.title || undefined,
      }
      : undefined,
    is_default: projectView?.default_view_id === view.id,
    board_sorting_stack: view.board_sorting_stack,
  };

  if (includeSettings) {
    response.board_sorting_mode = view.board_sorting_mode;
    response.board_sorting_order = view.board_sorting_order;
    response.board_filters = sanitizeBoardFilters(view.board_filters) || undefined;
    response.board_columns_view = view.board_columns_view || undefined;
    response.board_subtask_setting = view.board_subtask_setting;
    response.board_empty_sections = view.board_empty_sections;
  }

  return response;
}
