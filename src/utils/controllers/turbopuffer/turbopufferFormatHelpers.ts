import { createHash } from "crypto";
import { TextNode } from "node-html-parser";
import type { TurbopufferTaskRow, TurbopufferCommentRow, TurbopufferCustomInstructionFileRow } from "./turbopufferHelper";

export function buildProjectFilter(projectIds: number[], projectId?: number | null) {
  const allowedProjectIds = uniqueNumbers(projectIds);
  if (allowedProjectIds.length === 0) return null;

  const narrowedProjectIds =
    projectId != null && allowedProjectIds.includes(projectId)
      ? [projectId]
      : allowedProjectIds;

  if (narrowedProjectIds.length === 1) {
    return ["projectId", "Eq", narrowedProjectIds[0]];
  }

  return ["projectId", "In", narrowedProjectIds];
}

export function combineFilters(filters: Array<unknown[] | null>) {
  const compactFilters = filters.filter((filter): filter is unknown[] =>
    Boolean(filter)
  );

  if (compactFilters.length === 0) return undefined;
  if (compactFilters.length === 1) return compactFilters[0];
  return ["And", compactFilters];
}

export function normalizeTaskRow(row: TurbopufferTaskRow): TurbopufferTaskRow {
  return {
    ...row,
    id: row.id.toString(),
    ticketNumber: stringify(row.ticketNumber),
    title: stringify(row.title),
    descriptionText: searchPreviewText(stringify(row.descriptionText)),
    projectId: Number(row.projectId),
    creatorName: stringify(row.creatorName),
    status: stringify(row.status),
    updatedAt: stringify(row.updatedAt),
    searchText: stringify(row.searchText),
    uniqueIndex: Number(row.uniqueIndex),
    projectTitle: stringify(row.projectTitle),
  };
}

export function normalizeCommentRow(row: TurbopufferCommentRow): TurbopufferCommentRow {
  return {
    ...row,
    id: row.id.toString(),
    taskId: row.taskId.toString(),
    commentText: searchPreviewText(stringify(row.commentText)),
    creatorName: stringify(row.creatorName),
    projectId: Number(row.projectId),
    createdAt: stringify(row.createdAt),
    searchText: stringify(row.searchText),
    taskProjectId: Number(row.taskProjectId),
    taskProjectTitle: stringify(row.taskProjectTitle),
    taskTicketNumber: stringify(row.taskTicketNumber),
    taskTitle: stringify(row.taskTitle),
    taskStatus: stringify(row.taskStatus),
    taskUpdatedAt: stringify(row.taskUpdatedAt),
    taskUniqueIndex: Number(row.taskUniqueIndex),
  };
}

export function normalizeCustomInstructionFileRow(
  row: TurbopufferCustomInstructionFileRow
): TurbopufferCustomInstructionFileRow {
  return {
    ...row,
    id: row.id.toString(),
    projectId: Number(row.projectId),
    teamId: stringify(row.teamId),
    source: stringify(row.source),
    fileName: stringify(row.fileName),
    fileType: stringify(row.fileType),
    content: stringify(row.content),
    searchText: stringify(row.searchText),
    chunkIndex: Number(row.chunkIndex),
    updatedAt: stringify(row.updatedAt),
  };
}

function uniqueNumbers(values: number[]) {
  return Array.from(
    new Set(
      values
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value))
    )
  );
}

export function buildSearchText(...parts: string[]) {
  return parts.filter(Boolean).join(" ");
}

export function customInstructionFileRowId(
  projectId: number,
  source: string,
  chunkIndex: number
) {
  const sourceHash = createHash("sha256")
    .update(source)
    .digest("hex")
    .slice(0, 32);
  return `custom-instruction:${projectId}:${sourceHash}:${chunkIndex}`;
}

export function chunkText(text: string, size: number, overlap: number) {
  const normalized = normalizeWhitespace(text);
  if (!normalized) return [];

  const chunks: string[] = [];
  let start = 0;

  while (start < normalized.length) {
    const end = Math.min(normalized.length, start + size);
    chunks.push(normalized.slice(start, end));
    if (end === normalized.length) break;
    start = Math.max(end - overlap, start + 1);
  }

  return chunks;
}

export function normalizeWhitespace(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export function stringify(value: unknown) {
  if (value === null || value === undefined) return "";
  return String(value);
}

export function toIsoString(value: Date | string | null | undefined) {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString();

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString();
}

export function dateValue(value: string) {
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

export function convertToPlain(htmlString: string = "") {
  let plain = htmlString;
  while (/<[^>]*>/.test(plain)) {
    plain = plain.replace(/<[^>]*>/g, "");
  }
  return plain.replace(/[<>]/g, "");
}

export function searchPreviewText(htmlString: string = "") {
  return new TextNode(convertToPlain(htmlString)).text;
}
