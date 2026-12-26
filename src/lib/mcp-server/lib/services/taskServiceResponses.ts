import type { ProjectId, SectionId, UserId } from "@/lib/ids";
import type { McpTaskAssignee } from "@/lib/mcp/tasks/types";
import type { AttachmentUploadItem, InlineAttachmentOutcome } from "./attachment.service";

export interface PutAwayTaskResponse {
  success: true;
  task: {
    id: number;
    ticketNumber: string | null;
    projectId: ProjectId | number;
    status: 'Normal' | 'Archive' | 'Deleted';
    archivedAt: string | null;
    permanentlyDeleteAt: string | null;
  };
}

export interface TaskDetail {
  id: number;
  ticketNumber?: string;
  title: string;
  description: string;
  descriptionJson?: unknown;
  section: string;
  sectionId: SectionId | number;
  boardId: number;
  boardTitle: string;
  parent_id?: number;
  parent_task?: {
    id: number
    ticketNumber?: string
    title: string
    uniqueIndex: number 
  },
  sub_tasks: Array<{
    id: number
    ticketNumber?: string
    title: string
    uniqueIndex: number 
  }>;
  projectId: ProjectId | number;
  status: 'Normal' | 'Archive' | 'Deleted';
  priority?: {
    id: string;
    priority_index: number;
    Priority_Value: 'No Priority' | 'Urgent' | 'High' | 'Medium' | 'Low';
  };
  estimate?: {
    id: string;
    estimate_index: number;
    estimate_value: string;
    estimate_full_value?: string;
  };
  dueDate?: string;
  assignees?: Array<{
    id: number;
    email: string;
    displayName?: string;
  }>;
  followers?: Array<{
    id: number;
    email: string;
    displayName?: string;
  }>;
  labels?: Array<{
    id: string | number;
    name: string;
    color?: string;
  }>;
  attachments?: Array<{
    id: number;
    fileName: string;
    fileType: string;
    fileSize: number;
  }>;
  totalComments: number;
  createdAt: string;
  updatedAt: string;
  permanentlyDeleteAt: string | null;
  createdBy?: {
    id: number;
    email: string;
    displayName?: string;
  };
  link?: {
    url: string;
    format: string;
    example: string;
  };
}

export interface GetTaskResponse {
  success: boolean;
  tasks: TaskDetail[];
}

export interface UpdateTaskResponse extends Partial<InlineAttachmentOutcome> {
  success: boolean;
  task: TaskDetail;
  attachments?: AttachmentUploadItem[];
  attachment_status?: 'complete' | 'partial' | 'failed';
  failed_files?: Array<{ index: number; filename: string; error: string }>;
  attachment_error?: string;
  cleanup_confirmed?: boolean;
  retry_note?: string;
  message?: string;
}

export interface CreateTaskResponse extends Partial<InlineAttachmentOutcome> {
  success: boolean;
  task: TaskDetail;
  attachments?: AttachmentUploadItem[];
  attachment_status?: 'complete' | 'partial' | 'failed';
  failed_files?: Array<{ index: number; filename: string; error: string }>;
  attachment_error?: string;
  cleanup_confirmed?: boolean;
  retry_note?: string;
  message?: string;
}

export interface AssignUserResponse {
  success: boolean;
  assignees: Array<{ userId: UserId | number }>;
  assignStatus: 'Assigned' | 'Unassigned' | 'Conflict';
  assignmentOutcome?: 'created' | 'already-assigned';
  task?: TaskDetail;
  message?: string;
}

export interface TaskContextResponse {
  success: boolean;
  task: {
    id: number;
    ticketNumber?: string;
    title: string;
    description: string;
    section: string;
    labels: unknown[];
    assignees: unknown[];
    priority?: unknown;
    dueDate?: string;
  };
  parent: unknown | null;
  subtasks: unknown[];
  relatedTasks: Array<{
    id: number;
    ticketNumber?: string;
    title: string;
    uniqueIndex: number;
    section: string;
    assignees: McpTaskAssignee[];
    agentActivities: Array<{
      id: string;
      agentName: string | null;
      type: string;
      text: string;
      createdAt: string;
    }>;
    relationType: string;
    direction: 'outgoing' | 'incoming';
  }>;
  comments: Array<{
    id: number;
    author: string;
    text: string;
    createdAt: string;
  }>;
  linkedPRs: string[];
  commentCount: number;
  truncated: boolean;
}
