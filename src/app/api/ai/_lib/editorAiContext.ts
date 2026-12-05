import type { FilePart, UserContent } from "ai";
import type { TaskWriterFile } from "./editorAi";
import { searchComments, searchTasks, type TurbopufferCommentRow, type TurbopufferTaskRow } from "@/utils/controllers/turbopuffer/turbopufferHelper";
import { retrieveCustomInstructionFileContext } from "@/app/api/ai/_lib/customInstructions";
import { excludeLoadedTaskRows } from "@/app/api/ai/_lib/taskWriterPrompt";
import { mergeTaskWriterContextBudget } from "@/app/api/ai/_lib/taskWriterBoardResearch";
import { bufferMatchesDeclaredMime } from "@/lib/mcp/attachments/magicBytes";

const MODEL_IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

function modelImageMediaType(base64: string): string | null {
  const head = Buffer.from(base64.slice(0, 24), "base64");
  return MODEL_IMAGE_MEDIA_TYPES.find((mediaType) => bufferMatchesDeclaredMime(head, mediaType)) ?? null;
}

function inlineFilePart(
  data: string,
  mediaType: string,
  filename?: string | null
): FilePart | null {
  const readableMediaType = mediaType.startsWith("image/") ? modelImageMediaType(data) : mediaType;
  if (!readableMediaType) return null;
  return {
    type: "file",
    mediaType: readableMediaType,
    filename: filename ?? undefined,
    data: { type: "data", data },
  };
}

export function filePartFromTaskWriterFile(
  file: TaskWriterFile
): FilePart | null {
  const raw = file.url || file.base64 || file.data;
  if (!raw) return null;
  const mediaType = file.mimeType || file.type || "application/octet-stream";
  const dataUrl = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(raw);
  if (dataUrl) return inlineFilePart(dataUrl[3] || "", mediaType, file.fileName);

  const looksBase64 =
    /^[A-Za-z0-9+/=\s]+$/.test(raw) && raw.replace(/\s/g, "").length > 100;
  if (looksBase64 && !raw.startsWith("http")) {
    return inlineFilePart(raw.replace(/\s/g, ""), mediaType, file.fileName);
  }

  try {
    return {
      type: "file",
      mediaType,
      filename: file.fileName ?? undefined,
      data: new URL(raw),
    };
  } catch {
    return null;
  }
}

export function createTaskWriterUserContent(
  input: string,
  files: TaskWriterFile[]
): UserContent {
  const fileParts = files
    .map(filePartFromTaskWriterFile)
    .filter((part): part is FilePart => part !== null);
  if (fileParts.length === 0) return input;
  return [{ type: "text", text: input }, ...fileParts];
}

function taskRowToContext(row: TurbopufferTaskRow) {
  return [
    `taskId:${row.uniqueIndex}`,
    `projectId:${row.projectId}`,
    row.ticketNumber ? `ticketNumber:${row.ticketNumber}` : "",
    row.title ? `title:${row.title}` : "",
    row.descriptionText ? `description:${row.descriptionText}` : "",
    row.status ? `status:${row.status}` : "",
    row.projectTitle ? `project:${row.projectTitle}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function commentRowToContext(row: TurbopufferCommentRow) {
  return [
    `taskId:${row.taskUniqueIndex}`,
    `projectId:${row.projectId}`,
    `commentId:${row.id}`,
    row.taskTicketNumber ? `ticketNumber:${row.taskTicketNumber}` : "",
    row.taskTitle ? `taskTitle:${row.taskTitle}` : "",
    row.commentText ? `comment:${row.commentText}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export async function retrieveTaskWriterContext(args: {
  principal?: import("@/lib/rag/retrieveBoardKnowledge").BoardKnowledgePrincipal;
  projectId: number;
  projectIds?: number[];
  prompt: string;
  aiMode?: string | null;
  taskIds?: number[];
  reserveCommentBudget?: boolean;
  taskSearch?: Promise<TurbopufferTaskRow[]>;
}) {
  if (args.principal?.teamScope != null) {
    await (await import("./customInstructions")).assertProjectAccess(args.principal.userId, args.projectId, args.principal.agentId, args.principal.teamScope);
  }
  const taskIds = (args.taskIds ?? []).filter((id) => Number.isInteger(id));
  const projectIds = args.projectIds?.length
    ? args.projectIds
    : [args.projectId];

  const [taskRowsRaw, commentRowsRaw, customInstructionFileContext] =
    await Promise.all([
      args.taskSearch ??
      searchTasks({
        searchQuery: args.prompt,
        projectIds,
        excludeStatuses: ["Deleted", "Archive"],
        topK: 50,
      }),
      searchComments({
        searchQuery: args.prompt,
        projectIds,
        excludeStatuses: ["Deleted", "Archive"],
        topK: 60,
        limit: 50,
      }),
      retrieveCustomInstructionFileContext({
        principal: args.principal,
        projectId: args.projectId,
        prompt: args.prompt,
      }),
    ]);

  const authorized = await (await import("@/lib/rag/authorizeIndexedRows")).authorizeIndexedRows(taskRowsRaw, commentRowsRaw, args.principal);
  const excluded = excludeLoadedTaskRows({
    taskRows: authorized.taskRows,
    commentRows: authorized.commentRows,
    loadedTaskIds: taskIds,
  });
  const { taskRows, commentRows } = args.reserveCommentBudget
    ? mergeTaskWriterContextBudget(excluded)
    : {
        taskRows: excluded.taskRows,
        commentRows: excluded.commentRows,
      };

  const rankedRows = args.reserveCommentBudget
    ? [...taskRows.map(taskRowToContext), ...commentRows.map(commentRowToContext)]
    : [...taskRows.map(taskRowToContext), ...commentRows.map(commentRowToContext)].slice(
        0,
        50
      );

  const projectContext = rankedRows.join("\n\n");

  return [projectContext, customInstructionFileContext]
    .filter(Boolean)
    .join("\n\n");
}

export function createDocumentAttachmentSummary(files: TaskWriterFile[]) {
  const namedFiles = files
    .map((file) => file.fileName || file.url || file.base64 || file.data || "")
    .filter(Boolean);
  if (namedFiles.length === 0) return "";
  return namedFiles
    .map(
      (name, index) =>
        `--- Content from ${name} ---\nChunk 1:\n[Attached file ${index + 1}: ${name}]`
    )
    .join("\n");
}
