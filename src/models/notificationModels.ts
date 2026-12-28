import type { BoardAccessSummary } from "@/lib/agents/boardAccessRequests/contracts";
import type { CommentId } from "@/lib/ids";
import type { NotificationType } from "@prisma/client";
import type {
  IAiFeedbackLogActivity,
  ITaskArchiveActivity,
  ITaskAssignedActivity,
  ITaskDueDateActivity,
  ITaskEstimateActivity,
  ITaskLabelActivity,
  ITaskMoveActivity,
  ITaskPriorityActivity,
  ITaskPullRequestActivity,
  ITaskUpdateDescriptionActivity,
  ITaskWaitingOnActivity,
} from "./ActivityModels";
import type { IAgent, IAssignees, IAttachment, IProject, ISavedContent, ITask, IUser } from "./model";

export interface IComment {
  id: string;
  text: string;
  summary?: string | null;
  createdAt: string;
  taskId: string;
  creatorId?: number;
  task?: ITask;
  creator?: IUser;
  agentId?: string;
  agent?: IAgent;
  agentDisplayName?: string | null;
  seen?: number[];
  project?: IProject;
  attachments?: IAttachment[];
  reactions?: IReaction[];
  savedContent?: ISavedContent[];
  activity?:
    | ITaskMoveActivity
    | ITaskPriorityActivity
    | ITaskAssignedActivity
    | ITaskEstimateActivity
    | ITaskLabelActivity
    | ITaskArchiveActivity
    | ITaskDueDateActivity
    | ITaskPullRequestActivity
    | ITaskUpdateDescriptionActivity
    | ITaskWaitingOnActivity
    | IAiFeedbackLogActivity;
}

export interface IReaction {
  id: string;
  unified: string;
  emoji: string;
  count: number;
  users: IUser[];
  names?: string[];
  user?: IUser;
}

export interface INotification {
  needsYouEnabled?: boolean;
  needsYouOnly?: boolean;
  needsYouScore?: number | null;
  needsYouReason?: string | null;
  needsYouSource?: string | null;
  boardAccessRequest?: BoardAccessSummary;
  id: string;
  waitingOnSynthetic?: boolean;
  type: NotificationType;
  computedSplit?: string;
  activeNotificationTypes?: NotificationType[];
  agentOnlyTypes?: NotificationType[];
  mutedTypes?: string[];
  returnedFromReminders?: boolean | null;
  isDecision?: boolean;
  decisionCommentId?: CommentId;
  directReply?: boolean;
  directReplyTypes?: NotificationType[];
  quietImportant?: boolean;
  earnedAt?: string;
  comment?: IComment;
  commentId?: number;
  status: string;
  seen: boolean;
  userId: number;
  user: IUser;
  createdAt: string;
  assignId?: number;
  assignee?: IAssignees;
  project?: IProject;
  task: ITask;
  taskId: number;
  unreadCount?: number;
  projectId: number;
  reaction?: IReaction;
  fromUserId: number;
  fromUser: IUser;
  notification_invite?: INotification_Invite;
  agentId?: string | null;
  agent?: IAgent;
  fromAgentId?: string | null;
  fromAgent?: IAgent;
  recentActors?: { displayName: string; photoURL: string | null }[];
  staleNudgeDays?: number;
  message?: string | null;
}

export interface INotificationCount {
  all: number;
  unseen: number;
}

export interface ICommentBody {
  comment: IComment;
  commentText: any;
  textOnly: string;
  taskId: number;
  taskTitle: string;
  commentId: any;
  taskLink: string;
  creatorName: string;
  emailArray?: (string | undefined)[];
}

export interface CreateInviteInterface {
  emails: string[];
  userId: number;
  projectId: number;
  projectName: string;
  invitedBy: string;
}

export interface IFCMReqBody {
  taskId: number;
  devices: any[];
  to?: string;
  type: string;
  notificationTitle: string;
  notificationBody: string;
  payload: any;
  taskTitle: string;
  afterAppDomain: string;
}

export interface FCMDeviceInfo {
  id: string;
  firebaseId: string;
  sendNotifications: boolean;
  userId: number;
}

export interface ITasksPlaylist {
  decisionCommentId?: CommentId;
  id?: number;
  uniqueIndex: number;
  projectId: number;
  notification?: INotification;
}

export interface INotification_Invite {
  id: number;
  inviteURL: string;
  notificationId: number;
  notification: Notification;
  inviteId: string;
  invite: any;
  createdAt: Date;
  userIdTo: number;
  userTo: IUser_Notification_Invites;
  userIdBy: number;
  userBy: IUser_Notification_Invites;
}

export interface IUser_Notification_Invites {
  id: number;
  userId: number;
  user: IUser;
  notificationInviteBy?: INotification_Invite;
  notificationInviteTo?: INotification_Invite;
}
