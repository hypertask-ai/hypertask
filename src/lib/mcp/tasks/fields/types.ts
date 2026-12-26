import { ServerError } from '@/lib/api/refusalError';
import type { AgentId, ProjectId, SectionId, TaskId } from '@/lib/ids';
import type { McpAuthContext } from '@/lib/mcp/auth';
import type { McpAgentSummary } from '@/lib/mcp/agents';
import type { NextRequest, NextResponse } from 'next/server';
import type { TaskDetail } from '@/lib/mcp/tasks/types';
import type { linkTaskPullRequest, unlinkTaskPullRequests } from '@/lib/pullRequests/taskPullRequests';
import type { EstimateConstants, PriorityConstants } from '@/lib/constants/constants';
import type { ActingAgent } from '@/lib/agents/activityAttribution';
import type { ContractFieldUpdates } from '@/lib/mcp/tasks/contractFields';
import type { parseGithubPullRequestUrl } from '@/lib/pullRequests/githubPullRequests';

export interface UpdateTaskResponse {
    success: boolean;
    tasks: TaskDetail[];
    idempotent_replayed?: true;
    task?: TaskDetail;
    agent?: McpAgentSummary;
    message?: string;
    failed_tasks?: Array<{ taskId: TaskId | number; error: string; status?: number; code?: string }>;
}

export interface UpdateTaskErrorResponse {
    success: false;
    tasks: TaskDetail[];
    error: string;
    code?: string;
    field?: string;
}

export class UpdateTaskPersistenceError extends ServerError {
    constructor(
        readonly response: UpdateTaskErrorResponse,
        readonly status: number = 500,
    ) {
        super(response.error)
        this.name = 'UpdateTaskPersistenceError'
    }
}

export type TaskUpdateResult =
    | { success: true; taskId: TaskId | number }
    | {
          success: false
          taskId: TaskId | number
          error: string
          status?: number
          code?: string
          field?: string
      }

export const VALID_STATUSES = ['Normal', 'Archive', 'Deleted'] as const;

export interface UpdateTaskBody {
    dry_run?: boolean;
    task_id?: number | number[];
    project_id?: number;
    ticket_number?: string | string[];
    unique_index?: number;
    priority?: number | string;
    estimate?: number;
    description?: string;
    content_type?: 'html' | 'markdown';
    inline_images?: boolean;
    title?: string;
    sectionId?: SectionId | number;
    expected_section_id?: number;
    expected_updated_at?: string;
    status?: typeof VALID_STATUSES[number];
    labels?: (string | number)[];
    add_labels?: (string | number)[];
    remove_labels?: (string | number)[];
    skip_if_labels_present?: (string | number)[];
    due_date?: string | null;
    assignee?: number[];
    remove_agents?: string[];
    parent_task_id?: number | null;
    risk_level?: string;
    acceptance_criteria?: string;
    verify_command?: string;
    pull_request_url?: string | null;
}

export interface TaskUpdateExecutionResult {
    response: NextResponse;
    outcome: 'success' | 'not_found' | 'error';
}

export type TaskUpdateAssigneeHandler = (input: {
    taskId: TaskId | number;
    projectId: ProjectId | number;
    userIds: number[];
    intent: 'assign' | 'unassign';
    user: {
        id: number;
        email: string;
        displayName: string | null;
        photoURL: string | null;
    };
    agentId: AgentId | string | null;
    teamScope?: McpAuthContext["teamScope"];
}) => Promise<void>;

export type TaskClearAssigneesHandler = (input: {
    taskId: TaskId | number;
    user: {
        id: number;
        email: string;
        displayName: string | null;
        photoURL: string | null;
    };
    agentId: AgentId | string | null;
    teamScope?: McpAuthContext["teamScope"];
}) => Promise<void>;

export interface ExecuteTaskUpdateOptions {
    request: NextRequest;
    ctx: McpAuthContext;
    requestBody: UpdateTaskBody;
    dryRun?: boolean;
    assignAssignees?: TaskUpdateAssigneeHandler;
    clearAssignees?: TaskClearAssigneesHandler;
    linkPullRequest?: typeof linkTaskPullRequest;
    unlinkPullRequest?: typeof unlinkTaskPullRequests;
    strictSideEffectFailures?: boolean;
    persist?: (
        persistTaskUpdates: () => Promise<UpdateTaskResponse>
    ) => Promise<UpdateTaskResponse>;
}

export interface TaskUpdateFieldContext {
    request: NextRequest;
    ctx: McpAuthContext;
    user: McpAuthContext['user'];
    requestBody: UpdateTaskBody;
    userObj: Parameters<NonNullable<ExecuteTaskUpdateOptions['assignAssignees']>>[0]['user'];
    baseUrl: string;
    authCookieHeader: string;
    sectionInfo: { section_title: string; projectId: ProjectId | number } | undefined;
    priorityConstant: typeof PriorityConstants[number] | null | undefined;
    estimateConstant: typeof EstimateConstants[number] | null | undefined;
    hasDueDate: boolean;
    hasTextOrParentUpdate: boolean;
    hasDescriptionUpdate: boolean;
    hasLabels: boolean;
    hasLabelMutation: boolean;
    hasContractFieldUpdate: boolean;
    contractFieldUpdates: ContractFieldUpdates;
    parsedPullRequest: ReturnType<typeof parseGithubPullRequestUrl>;
    clearPullRequest: boolean;
    assigneeUserIds: number[] | undefined;
    removeAgentRefs: string[] | undefined;
    assignAssignees: ExecuteTaskUpdateOptions['assignAssignees'];
    clearAssignees: ExecuteTaskUpdateOptions['clearAssignees'];
    linkPullRequest: typeof linkTaskPullRequest;
    unlinkPullRequest: typeof unlinkTaskPullRequests;
    strictSideEffectFailures: boolean;
}

export type TaskUpdateTarget = { id: number; sectionId: SectionId | number | null; projectId: ProjectId | number; status: string };
export type TaskUpdateActingAgent = ActingAgent | null;
