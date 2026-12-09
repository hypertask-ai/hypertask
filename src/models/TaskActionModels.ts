import type { ReminderConditions } from "@prisma/client";
import type { IView } from "./model";

export type RedirectMode =
  | "create-comment"
  | "read-edit-comments"
  | "read-edit-description"
  | "create-task-modal";
export interface NavigateToNextTaskParams {
  archiveNotification?: boolean;
  shouldNavigate?: boolean;
  remindMe?: boolean;
  force?: "forceNavigate";
  inboxFlow?: string | null;
  markAsDone?: boolean;
  taskStatus?: IStatus;
}
export interface IEditorAttachmentFile {
  name: string;
  size?: number | string | null;
  type: string;
  source?: string;
}
export interface RedirectAPIParams {
  content: string;
  id: string;
  text: string;
  navigateToNext: boolean;
  mode: RedirectMode;
  attachments_?: IEditorAttachmentFile[];
  inbox?: boolean;
  inboxFlow?: string | null;
  markAsDone?: boolean;
  taskStatus?: IStatus;
}

export type IStatus = "Normal" | "Archive" | "Deleted";

export type TRemoveFromInboxMode = "Task" | "Notification" | "Remind";
export interface DeleteTasks {
  id: number;
  section: string;
  sectionId: number;
  status: "Deleted" | "Archive";
}

export type TCommentOptionType =
  "Edit" | "React" | "Reply" | "Copy" | "New" | "Delete" | "Star" | "Pin";

export interface ICommentOption {
  title: string;
  type: TCommentOptionType;
  key?: string[];
}

export type TTaskOptionType =
  | "Remind"
  | "CopyURL"
  | "CopyFormattedURL"
  | "CopyShareURL"
  | "CopyShareFormattedURL"
  | "CopyTaskID"
  | "CopyTaskTitleAndTicketNumber"
  | "Archive"
  | "Delete"
  | "RemoveNotification"
  | "ShareTask"
  | "MoveInbox"
  | "RemoveSubtask"
  | "RemoveParent"
  | "Star"
  | "Duplicate"
  | "Follow"
  | "Unfollow";

export interface ITaskOption {
  title: string;
  type: TTaskOptionType;
  key: string[];
}

export interface IViewType {
  view: IView;
  type: "Unsaved" | "Applied" | "Default";
}

export type TViewAPICall =
  "switch" | "rename" | "unsaved" | "update" | "reset" | "delete";
export interface IViewAPI {
  call: TViewAPICall;
  view?: IView;
}

export interface IRemindAll {
  display: string;
  type: ReminderConditions;
}

export type TShareTaskType = "Domain" | "Anyone";

export interface IShareTaskOption {
  display: string;
  type: TShareTaskType;
}

export type HTCContext = "Task" | "Kanban" | "Inbox" | "Others";

export interface IAllCommands {
  context: HTCContext;
  triageInboxEnabled?: boolean;
  bulkSelectionCount?: number;
  bulkMoveBoardEnabled?: boolean;
  kanbanSelectAllEnabled?: boolean;
  task?: {
    taskId: number;
    projectId: number;
    sectionId: number | null;
  };
  appShellRailOn?: boolean;
  agentChatOn?: boolean;
  showArchivedOnBoard?: boolean;
  boardZoomedOut?: boolean;
  searchOptions?: {
    includeArchived: boolean;
  };
  projectOptions?: {
    stalenessEnabled: boolean;
    stalenessViewEnabled?: boolean;
    autoArchiveEnabled?: boolean;
  };
  taskOptions?: {
    isApple: boolean;
    isArchived: boolean;
    hasNotifications: boolean;
    isKanban: boolean;
    isMyTasks?: boolean;
    hasSubtasks: boolean;
    hasParent: boolean;
    isStarred: boolean;
    showHistory?: boolean;
    timeTrackingEnabled: boolean;
  };
  commentOptions?: {
    isApple: boolean;
    isCurrentUserCreator: boolean;
    isPinned: boolean;
    blockerCommentEnabled?: boolean;
    isBlocker?: boolean;
    isStarred: boolean;
    creatorId?: number;
  };
}
