import type { NamespaceWriteParams } from "@turbopuffer/turbopuffer/resources/namespaces";

export type TurbopufferTaskRow = {
  id: string;
  ticketNumber: string;
  title: string;
  descriptionText: string;
  projectId: number;
  creatorName: string;
  status: string;
  updatedAt: string;
  searchText: string;
  uniqueIndex: number;
  projectTitle: string;
  $dist?: number;
};

export type TurbopufferCommentRow = {
  id: string;
  taskId: string;
  commentText: string;
  creatorName: string;
  projectId: number;
  createdAt: string;
  searchText: string;
  taskProjectId: number;
  taskProjectTitle: string;
  taskTicketNumber: string;
  taskTitle: string;
  taskStatus: string;
  taskUpdatedAt: string;
  taskUniqueIndex: number;
  $dist?: number;
};

export type TurbopufferPageRow = {
  id: string;
  title: string;
  contentText: string;
  projectId: number;
  projectTitle: string;
  updatedAt: string;
  searchText: string;
};

export type TurbopufferCustomInstructionFileRow = {
  id: string;
  projectId: number;
  teamId: string;
  source: string;
  fileName: string;
  fileType: string;
  content: string;
  searchText: string;
  chunkIndex: number;
  updatedAt: string;
  $dist?: number;
};

type TurbopufferVectorRow<T> = T & {
  vector?: number[];
};

export const taskNamespaceSchema = {
  ticketNumber: { type: "string", full_text_search: true },
  title: { type: "string", full_text_search: true },
  descriptionText: { type: "string", full_text_search: true },
  searchText: { type: "string", full_text_search: true },
  projectId: { type: "int", filterable: true },
  creatorName: { type: "string", filterable: true },
  status: { type: "string", filterable: true },
  updatedAt: { type: "string" },
  uniqueIndex: { type: "int" },
  projectTitle: { type: "string" },
  keywordOnly: { type: "bool" },
} satisfies NonNullable<NamespaceWriteParams["schema"]>;

export const commentNamespaceSchema = {
  taskId: { type: "string", filterable: true },
  commentText: { type: "string", full_text_search: true },
  searchText: { type: "string", full_text_search: true },
  creatorName: { type: "string", filterable: true },
  projectId: { type: "int", filterable: true },
  createdAt: { type: "string" },
  taskProjectId: { type: "int", filterable: true },
  taskProjectTitle: { type: "string" },
  taskTicketNumber: { type: "string" },
  taskTitle: { type: "string" },
  taskStatus: { type: "string", filterable: true },
  taskUpdatedAt: { type: "string" },
  taskUniqueIndex: { type: "int" },
  keywordOnly: { type: "bool" },
} satisfies NonNullable<NamespaceWriteParams["schema"]>;

export const pageNamespaceSchema = {
  title: { type: "string", full_text_search: true },
  contentText: { type: "string", full_text_search: true },
  projectId: { type: "int", filterable: true },
  projectTitle: { type: "string" },
  updatedAt: { type: "string" },
  searchText: { type: "string", full_text_search: true },
} satisfies NonNullable<NamespaceWriteParams["schema"]>;

export const customInstructionFileNamespaceSchema = {
  projectId: { type: "int", filterable: true },
  teamId: { type: "string", filterable: true },
  source: { type: "string", filterable: true },
  fileName: { type: "string", full_text_search: true },
  fileType: { type: "string", filterable: true },
  content: { type: "string", full_text_search: true },
  searchText: { type: "string", full_text_search: true },
  chunkIndex: { type: "int" },
  updatedAt: { type: "string" },
} satisfies NonNullable<NamespaceWriteParams["schema"]>;

export const TASK_INCLUDE_ATTRIBUTES = [
  "ticketNumber",
  "title",
  "descriptionText",
  "projectId",
  "creatorName",
  "status",
  "updatedAt",
  "uniqueIndex",
  "projectTitle",
];

export const COMMENT_INCLUDE_ATTRIBUTES = [
  "taskId",
  "commentText",
  "creatorName",
  "projectId",
  "createdAt",
  "taskProjectId",
  "taskProjectTitle",
  "taskTicketNumber",
  "taskTitle",
  "taskStatus",
  "taskUpdatedAt",
  "taskUniqueIndex",
];

export const CUSTOM_INSTRUCTION_FILE_INCLUDE_ATTRIBUTES = [
  "projectId",
  "teamId",
  "source",
  "fileName",
  "fileType",
  "content",
  "chunkIndex",
  "updatedAt",
];
