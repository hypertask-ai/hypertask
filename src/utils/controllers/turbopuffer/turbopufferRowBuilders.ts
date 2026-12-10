import { Prisma } from "@prisma/client";
import {
  buildSearchText,
  customInstructionFileRowId,
  chunkText,
  normalizeWhitespace,
  stringify,
  toIsoString,
  convertToPlain,
} from "./turbopufferFormatHelpers";
import type {
  TurbopufferTaskRow,
  TurbopufferCommentRow,
  TurbopufferPageRow,
  TurbopufferCustomInstructionFileRow,
} from "./turbopufferSchemas";

export const turbopufferTaskInclude = {
  user: true,
  description_: true,
  project: {
    select: {
      title: true,
    },
  },
} satisfies Prisma.TaskInclude;

export const turbopufferCommentInclude = {
  creator: true,
  agent: { select: { displayName: true } },
  task: {
    select: {
      id: true,
      projectId: true,
      ticketNumber: true,
      title: true,
      status: true,
      updatedAt: true,
      uniqueIndex: true,
      project: {
        select: {
          title: true,
        },
      },
    },
  },
} satisfies Prisma.CommentInclude;

export const turbopufferPageInclude = {
  project: {
    select: {
      title: true,
    },
  },
} satisfies Prisma.PageInclude;

export type TaskForTurbopuffer = Prisma.TaskGetPayload<{
  include: typeof turbopufferTaskInclude;
}>;

export type CommentForTurbopuffer = Prisma.CommentGetPayload<{
  include: typeof turbopufferCommentInclude;
}>;

export type PageForTurbopuffer = Prisma.PageGetPayload<{
  include: typeof turbopufferPageInclude;
}>;

const CUSTOM_INSTRUCTION_CHUNK_SIZE = 1800;
const CUSTOM_INSTRUCTION_CHUNK_OVERLAP = 200;
export const CUSTOM_INSTRUCTION_MAX_CHUNKS = 50;

export function buildTurbopufferTaskRow(
  task: TaskForTurbopuffer
): TurbopufferTaskRow {
  const ticketNumber = stringify(task.ticketNumber);
  const title = stringify(task.title);
  const descriptionText = convertToPlain(task.description_?.content ?? "");

  return {
    id: task.id.toString(),
    ticketNumber,
    title,
    descriptionText,
    projectId: task.projectId,
    creatorName: stringify(task.user?.displayName),
    status: stringify(task.status),
    updatedAt: toIsoString(task.updatedAt),
    searchText: buildSearchText(ticketNumber, title, descriptionText),
    uniqueIndex: task.uniqueIndex,
    projectTitle: stringify(task.project?.title),
  };
}

export function buildTurbopufferCommentRow(
  comment: CommentForTurbopuffer
): TurbopufferCommentRow | null {
  if (comment.activity) return null;

  const commentText = convertToPlain(comment.text ?? "");
  const task = comment.task;

  return {
    id: comment.id.toString(),
    taskId: comment.taskId.toString(),
    commentText,
    creatorName: stringify(
      comment.agent?.displayName ??
        comment.agentDisplayName ??
        comment.creator?.displayName
    ),
    projectId: task.projectId,
    createdAt: toIsoString(comment.createdAt),
    searchText: commentText,
    taskProjectId: task.projectId,
    taskProjectTitle: stringify(task.project?.title),
    taskTicketNumber: stringify(task.ticketNumber),
    taskTitle: stringify(task.title),
    taskStatus: stringify(task.status),
    taskUpdatedAt: toIsoString(task.updatedAt),
    taskUniqueIndex: task.uniqueIndex,
  };
}

export function buildTurbopufferPageRow(
  page: PageForTurbopuffer
): TurbopufferPageRow {
  const title = stringify(page.title);
  const contentText = stringify(page.contentText);

  return {
    id: page.id.toString(),
    title,
    contentText,
    projectId: page.projectId,
    projectTitle: stringify(page.project?.title),
    updatedAt: toIsoString(page.updatedAt),
    searchText: buildSearchText(title, contentText),
  };
}

export function buildCustomInstructionFileRows(args: {
  projectId: number;
  teamId: string;
  source: string;
  fileName: string;
  fileType: string;
  content: string;
}): TurbopufferCustomInstructionFileRow[] {
  const normalizedContent =
    normalizeWhitespace(convertToPlain(args.content)) ||
    normalizeWhitespace(`${args.fileName} ${args.source}`);
  const chunks = chunkText(
    normalizedContent,
    CUSTOM_INSTRUCTION_CHUNK_SIZE,
    CUSTOM_INSTRUCTION_CHUNK_OVERLAP
  ).slice(0, CUSTOM_INSTRUCTION_MAX_CHUNKS);
  const updatedAt = new Date().toISOString();

  return chunks.map((content, chunkIndex) => ({
    id: customInstructionFileRowId(args.projectId, args.source, chunkIndex),
    projectId: args.projectId,
    teamId: stringify(args.teamId),
    source: args.source,
    fileName: args.fileName,
    fileType: args.fileType,
    content,
    searchText: buildSearchText(args.fileName, args.fileType, content),
    chunkIndex,
    updatedAt,
  }));
}
