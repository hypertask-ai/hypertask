import type { ProjectId, SectionId } from "@/lib/ids";
import type { ListTasksInput } from '../../validations/task.validation';
import { appendListQueryParams } from '@/lib/mcp/listQuery';
import { getEstimateFullValue, getEstimateValue, getPriorityValue } from '../../utils/constants';
import { getTaskLinkInfo } from '../../utils/task-link';
import type { TaskDetail } from './taskServiceResponses';

export interface TaskListItem {
  id: number;
  ticketNumber?: string;
  title: string;
  description: string;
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
  priority?: 'Urgent' | 'High' | 'Medium' | 'Low';
  dueDate?: string;
  assigneeCount: number;
  labels: Array<{
    id: string | number;
    name: string;
  }>;
  labelCount: number;
  commentCount: number;
  createdAt: string;
  updatedAt: string;
  permanentlyDeleteAt: string | null;
  link?: {
    url: string;
    format: string;
    example: string;
  };
}

export interface ListTasksResponse {
  success: boolean;
  tasks: TaskListItem[];
  total: number;
  limit: number;
  offset?: number;
  has_more?: boolean;
  next_offset?: number;
  nextCursor?: string | null;
}

export interface TaskTreeNode {
  id: number;
  ticketNumber?: string;
  title: string;
  uniqueIndex?: number;
  children?: TaskTreeNode[];
}

export interface GetTaskTreeResponse {
  success: boolean;
  tree: TaskTreeNode;
}

export function normalizeTaskDetail(task: TaskDetail): TaskDetail {
  const normalizedTask = { ...task };

  if (normalizedTask.priority?.priority_index !== undefined) {
    normalizedTask.priority = {
      ...normalizedTask.priority,
      Priority_Value: getPriorityValue(normalizedTask.priority.priority_index),
    };
  }

  if (normalizedTask.estimate?.estimate_index !== undefined) {
    normalizedTask.estimate = {
      ...normalizedTask.estimate,
      estimate_value: getEstimateValue(normalizedTask.estimate.estimate_index),
      estimate_full_value: getEstimateFullValue(normalizedTask.estimate.estimate_index),
    };
  }

  const linkInfo = getTaskLinkInfo({
    ticketNumber: normalizedTask.ticketNumber,
    projectId: normalizedTask.projectId as ProjectId,
  });
  if (linkInfo) {
    normalizedTask.link = linkInfo;
  }

  return normalizedTask;
}

export function buildTaskListQuery(validatedInput: ListTasksInput): URLSearchParams {
  const queryParams = new URLSearchParams();

  if (validatedInput.project_id) {
    queryParams.append('project_id', String(validatedInput.project_id));
  }
  if (validatedInput.section_id !== undefined) {
    queryParams.append('section_id', String(validatedInput.section_id));
  } else if (validatedInput.section) {
    queryParams.append('section', String(validatedInput.section));
  }
  if (validatedInput.assigned_to !== undefined) {
    if (validatedInput.assigned_to === 'me') {
      queryParams.append('assigned_to', 'me');
    } else if (validatedInput.assigned_to === 'unassigned') {
      queryParams.append('assigned_to', 'unassigned');
    } else if (typeof validatedInput.assigned_to === 'number') {
      queryParams.append('assigned_to', String(validatedInput.assigned_to));
    } else if (Array.isArray(validatedInput.assigned_to)) {
      validatedInput.assigned_to.forEach((userId) => {
        queryParams.append('assigned_to', String(userId));
      });
    }
  }
  if (validatedInput.priority !== undefined) {
    if (typeof validatedInput.priority === 'string') {
      queryParams.append('priority', validatedInput.priority);
    } else if (Array.isArray(validatedInput.priority)) {
      validatedInput.priority.forEach((p) => {
        queryParams.append('priority', p);
      });
    }
  }
  if (validatedInput.has_due_date !== undefined) {
    queryParams.append('has_due_date', String(validatedInput.has_due_date));
  }
  if (validatedInput.due_date_before) {
    queryParams.append('due_date_before', String(validatedInput.due_date_before));
  }
  if (validatedInput.due_date_after) {
    queryParams.append('due_date_after', String(validatedInput.due_date_after));
  }
  if (validatedInput.status) {
    queryParams.append('status', String(validatedInput.status));
  }
  if (validatedInput.labels) {
    const labelsArray = Array.isArray(validatedInput.labels)
      ? validatedInput.labels
      : [validatedInput.labels];
    labelsArray.forEach((label: string | number) => {
      queryParams.append('labels', String(label));
    });
  }
  if (validatedInput.created_by) {
    queryParams.append('created_by', String(validatedInput.created_by));
  }
  if (validatedInput.updated_since) {
    queryParams.append('updated_since', String(validatedInput.updated_since));
  }
  if (validatedInput.created_since) {
    queryParams.append('created_since', String(validatedInput.created_since));
  }
  if (validatedInput.has_comments !== undefined) {
    queryParams.append('has_comments', String(validatedInput.has_comments));
  }
  if (validatedInput.has_attachments !== undefined) {
    queryParams.append('has_attachments', String(validatedInput.has_attachments));
  }
  if (validatedInput.search) {
    queryParams.append('search', String(validatedInput.search));
  }
  if (validatedInput.limit !== undefined) {
    queryParams.append('limit', String(validatedInput.limit));
  }
  if (validatedInput.offset !== undefined) {
    queryParams.append('offset', String(validatedInput.offset));
  }
  if (validatedInput.sort_by) {
    queryParams.append('sort_by', String(validatedInput.sort_by));
  }
  if (validatedInput.sort_order) {
    queryParams.append('sort_order', String(validatedInput.sort_order));
  }
  appendListQueryParams(queryParams, validatedInput)
  return queryParams;
}
