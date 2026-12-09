import type { EmptySections, SortingMode, SortingOrder, SubtaskSetting, SubscriptionPlan, ViewVisibility } from "@prisma/client";
import type { IFilterSettings } from "@/models/Filters/model.js";

import type { IAgent, IAttachment, IEstimate, IGoogleAccount, IPriority, ISavedContent, ISection, ITask, ITaskShare, ITeamByokApiKey, IUser } from "./model";

export interface ITeam {
  stripe_customer_id: string;
  id: string;
  activeSubscriptionPlanItemId?: string;
  activeSubscriptionPlanId?: string;
  compedUntil?: Date | string | null;
  compedPlan?: "Pro" | "BYOK" | null;
  title: string;
  description?: string;
  projects: IProject[];
  members: any[];
  totalSeats: number;
  subscriptionPlan?: SubscriptionPlan[];
  subscriptionPlanId?: string;
  invites?: any;
  googleAccount: IGoogleAccount;
  googleAccountId: string;
  team_activity: {
    hasCompletedTrial: boolean;
  };
  byokApiKeys?: ITeamByokApiKey[];
  allowedEmailDomains?: string[];
}

export interface ICycle {
  id: number;
  projectId: number;
  number: number;
  startDate: Date | string;
  endDate: Date | string;
  rolledOverAt?: Date | string | null;
  assignable?: boolean;
}

export interface IProject {
  googleAccount: IGoogleAccount;
  googleAccountId?: string;
  filters: IFilterSettings | null | string;
  teamId?: string;
  firstTask?: ITask | null;
  uniqueIdentifier?: string;
  section?: ISection[];

  name: string;
  title?: string;
  description?: string;
  ownerId: string;
  owner: IUser;
  id: number;
  createdAt: string;
  members: IMember[];
  section_title: string[];
  sections: ISection[];
  filteredSections: ISection[];
  team: ITeam;
  tasks?: ITask[] | null;
  priority?: IPriority;
  estimate?: IEstimate;
  status: string;
  sorting_mode: SortingMode;
  timeTrackingEnabled: boolean;
  showTimeTotals?: boolean;
  stalenessEnabled: boolean;
  staleWarnDays?: number | null;
  staleHotDays?: number | null;
  staleNudgeEnabled: boolean;
  autoArchiveAfterDays?: number | null;
  cyclesEnabled?: boolean;
  cycles?: ICycle[];
  _count?: {
    section: number;
    tasks: number;
    members?: number;
  };
  project_view?: IProjectView;
  ai_custom_instructions?: IAiCustomInstructions[];
  tasksSharing?: ITaskShare[];
  savedContent?: ISavedContent[];
}

export interface IAiCustomInstructions {
  id: number;
  visibility: ViewVisibility;
  projectId: number;
  project?: IProject;
  customInstruction: string;
  source_selected?: string;
  model_selected?: string;
  lastUpdatedAt: Date;
  attachments: IAttachment[];
}
export interface IView {
  id: string;
  userId: number;
  owner: IUser;
  createdAt: Date;
  applied_in_project_view?: IProjectView;
  user_project_views: IUserProjectView[];
  visibility: ViewVisibility;
  title: string;
  slug?: string;
  project_view_id: string;
  project_view: IProjectView;
  board_sorting_mode: SortingMode;
  board_sorting_order: SortingOrder;
  board_sorting_stack?: { mode: SortingMode; order: SortingOrder }[] | null;
  board_filters?: object;
  board_columns_view?: object;
  board_subtask_setting?: SubtaskSetting;
  board_subtask_explicit?: boolean;
  board_empty_sections?: EmptySections;
  board_staleness?: boolean | null;
  board_show_archived?: boolean | null;
  table_sort_column?: string | null;
  table_sort_direction?: string | null;
  table_sort_stack?: { column: string; direction: "asc" | "desc" }[] | null;
  table_columns?: { keys: string[]; widths: Record<string, number> } | null;
  table_group_by?: string | null;
  table_collapsed_sections?: string | null;
  board_layout?: "Board" | "Table" | null;
  ViewLastUsed: IView_Last_Used[];
}

export interface IView_Last_Used {
  id: string;
  createdAt: Date;
  lastUsedAt?: Date | null;
  board_empty_sections?: EmptySections | null;
  userId: number;
  viewId: string;
  user: IUser;
  view: IView;
}

export interface IProjectView {
  id: string;
  createdAt: Date;
  projectId: number;
  project: IProject;
  allViews?: IView[];
  user_project_views: IUserProjectView[];
  default_view_order?: string[] | null;
  default_view_id?: string;
  default_view?: IView;
  board_subtask_setting_for_default_view?: SubtaskSetting;
}

export interface IUserProjectView {
  id: string;
  createdAt: Date;
  userId: number;
  view_order?: string[] | null;
  appliedViewId?: string;
  appliedView?: IView;
  unsavedViewId?: string;
  unsavedView?: IView;
  project_view_id: string;
  project_view: IProjectView;
}

export interface IMember {
  id: number;
  projectId: number;
  project: IProject;
  userId: number;
  user: IUser;
  status: string;
  invitedAt: string;
  acceptedAt: string;
  role?: "Admin" | "Member";
  agentId?: string;
  agent?: IAgent;
}

export interface IAssignees {
  id: number;
  assignerId: number;
  assigner: IUser;
  userId: number;
  user: IUser;
  taskId: number;
  task: ITask;
  agentId?: string;
  agent?: IAgent;
  agentAssignerId?: string;
  agentAssigner?: IAgent;
  snoozeUntil?: string | null;
}
