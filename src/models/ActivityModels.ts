import { Status } from "@prisma/client";
import { IAgent, IEstimate, IPriority, IUser, IUserActor } from "./model";

export interface ITaskMoveActivity {
  type: "TaskMove";
  data: {
    fromUserId: number;
    fromUserDisplayName: string;
    fromUser?: IUserActor;
    fromAgent?: IAgent | null;
    toSection?: {
      sectionId: number | null;
      sectionTitle: string;
    };
    fromSection?: {
      sectionId: number | null;
      sectionTitle: string;
    };
    currentSection?: {
      sectionId: number | null;
      sectionTitle: string;
    };
    statusFlipCount?: number;
    quickMoveCollapsed?: boolean;
  };
}

export interface ITaskUpdateDescriptionActivity {
  type: "TaskDescriptionUpdate";
  data: {
    fromUserId: number;
    fromUserDisplayName: string;
    fromUser?: IUserActor;
    fromAgent?: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    } | null;
  };
}

export interface ITaskPullRequestActivity {
  type: "TaskPullRequest";
  data: {
    fromUserId?: number;
    fromUser?: IUser;
    fromAgent?: IAgent | null;
    action: "linked" | "unlinked" | "state_changed" | "closed";
    pullRequest: {
      url: string;
      title: string;
      number: number;
      repository: string;
      displayState: "open" | "checks_red" | "green" | "merged";
    };
  };
}

export interface IAiFeedbackLogActivity {
  type: "AiFeedbackLog";
  data: { text: string };
}

export interface ITaskWaitingOnActivity {
  type: "TaskWaitingOn";
  data: {
    fromUserId: number;
    fromUser: IUser;
    fromAgent?: { id: string; displayName: string; photoURL?: string | null };
    waitingOnDisplayName?: string | null;
    waitingOnAgentId?: string | null;
    waitingOnPrivate?: boolean;
    waitingOnAgentOwnerId?: number | null;
    blockerCleared?: boolean;
    reason?: string | null;
  };
}

export interface ITaskDueDateActivity {
  type: "TaskDueDate";
  data: {
    fromUserId: number;
    fromUserDisplayName: string;
    fromUser?: IUser;
    fromAgent?: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    } | null;
    toDueDate?: Date;
    fromDueDate?: Date;
  };
}
export interface ITaskArchiveActivity {
  type: "TaskArchive";
  data: {
    fromUserId: number;
    fromUserDisplayName: string;
    fromUser?: IUser;
    fromAgent?: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    } | null;
    newStatus: Status;
  };
}

export interface ITaskPriorityActivity {
  type: "TaskPriority";
  data: {
    fromUserId: number;
    fromUserDisplayName: string;
    fromUser?: IUser;
    fromAgent?: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    };
    toPriority?: {
      priority_index: number;
      Priority_Value: string;
      priority?: IPriority;
    };
    fromPriority?: {
      priority_index?: number;
      Priority_Value?: string;
      priority?: IPriority;
    };
  };
}

export interface ITaskAssignedActivity {
  type: "TaskAssigned";
  data: {
    fromUser: {
      userId: number;
      displayName: string;
      user: any;
    };
    toUser: {
      userId: number;
      displayName: string;
      user: any;
    };
    fromAgent?: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    };
    toAgent?: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    };
    updatedStatus: "Assigned" | "Unassigned";
    fromUserId: number;
    isSelfAssignment?: boolean;
  };
}

export interface ITaskEstimateActivity {
  type: "TaskEstimate";
  data: {
    fromUserId: number;
    fromUserDisplayName: string;
    fromUser?: IUser;
    fromAgent?: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    } | null | undefined;
    toEstimate: {
      estimate_index: number;
      estimate_value: string;
      estimate?: IEstimate;
    };
    fromEstimate?: {
      estimate_index?: number;
      estimate_value?: string;
      estimate?: IEstimate;
    };
  };
}

export type TTaskStatus = "Created" | "Assigned" | "Removed";
export interface ITaskLabelActivityActor {
  id: number;
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
}

export interface ITaskLabelActivityLabel {
  id: number;
  taskId: number;
  labelId: string;
  label?: { id: string; value: string } | null;
}

export interface ITaskLabelActivity {
  type: "TaskLabel";
  status: TTaskStatus;
  data: {
    fromUserId: number;
    fromUserDisplayName: string;
    fromUser?: ITaskLabelActivityActor;
    fromAgent?: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    } | null;
    toLabel: ITaskLabelActivityLabel;
  };
}
