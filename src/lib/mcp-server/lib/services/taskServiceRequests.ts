import type {
  AssignUserInput,
  CreateTaskInput,
  GetTaskInput,
  MoveTaskBetweenBoardsInput,
  TaskDescriptionHistoryInput,
} from '../../validations/task.validation';

export function buildGetTaskQuery(input: GetTaskInput): {
  queryParams: URLSearchParams;
  fieldList: string;
} {
  const queryParams = new URLSearchParams();

  if (input.task_id) {
    input.task_id.forEach((taskId) => {
      queryParams.append('task_id', String(taskId));
    });
  } else if (input.ticket_number) {
    input.ticket_number.forEach((ticketNumber) => {
      queryParams.append('ticket_number', ticketNumber);
    });
  } else if (input.unique_index !== undefined && input.project_id !== undefined) {
    queryParams.append('project_id', String(input.project_id));
    queryParams.append('unique_index', String(input.unique_index));
  }

  if (input.project_id && input.unique_index === undefined) {
    queryParams.append('project_id', String(input.project_id));
  }

  const fieldList = input.fields === undefined
    ? ''
    : (Array.isArray(input.fields) ? input.fields.join(',') : input.fields).trim();
  if (fieldList) queryParams.append('fields', fieldList);

  return { queryParams, fieldList };
}

export function buildDescriptionHistoryQuery(
  input: TaskDescriptionHistoryInput
): URLSearchParams {
  const queryParams = new URLSearchParams();
  if (input.task_id !== undefined) {
    queryParams.set('task_id', String(input.task_id));
  }
  if (input.ticket_number !== undefined) {
    queryParams.set('ticket_number', input.ticket_number);
  }
  if (input.unique_index !== undefined) {
    queryParams.set('unique_index', String(input.unique_index));
  }
  if (input.project_id !== undefined) {
    queryParams.set('project_id', String(input.project_id));
  }
  return queryParams;
}

export function buildDescriptionRestoreBody(
  input: TaskDescriptionHistoryInput
): Record<string, unknown> {
  return {
    ...(input.task_id === undefined ? {} : { task_id: input.task_id }),
    ...(input.ticket_number === undefined ? {} : { ticket_number: input.ticket_number }),
    ...(input.unique_index === undefined ? {} : { unique_index: input.unique_index }),
    ...(input.project_id === undefined ? {} : { project_id: input.project_id }),
    version_id: input.version_id,
  };
}

export function buildCreateTaskBody(
  input: Omit<CreateTaskInput, 'attachments'>
): Record<string, unknown> {
  const body: Record<string, unknown> = { project_id: input.project_id };
  for (const key of ['title', 'description', 'content_type', 'inline_images', 'section_id', 'priority', 'estimate', 'labels', 'due_date', 'parent_task_id', 'assignee', 'compose', 'prompt', 'custom_instructions'] as const) {
    if (input[key] !== undefined) body[key] = input[key];
  }
  return body;
}

export function buildMoveTaskBody(
  input: MoveTaskBetweenBoardsInput
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    target_project_id: input.target_project_id,
  };
  if (input.target_section_id !== undefined) {
    body.target_section_id = input.target_section_id;
  }
  if (input.task_id !== undefined) body.task_id = input.task_id;
  if (input.ticket_number !== undefined) body.ticket_number = input.ticket_number;
  if (input.unique_index !== undefined) body.unique_index = input.unique_index;
  if (input.project_id !== undefined) body.project_id = input.project_id;
  return body;
}

export function buildAssignUserBody(input: AssignUserInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (input.task_id !== undefined) body.task_id = input.task_id;
  if (input.ticket_number !== undefined) body.ticket_number = input.ticket_number;
  if (input.project_id !== undefined) body.project_id = input.project_id;
  if (input.unique_index !== undefined) body.unique_index = input.unique_index;

  if (input.assign_self === true) {
    body.assign_self = true;
  } else if (input.agent_id !== undefined) {
    body.agent_id = input.agent_id;
  } else if (input.user_id !== undefined) {
    body.user_id = input.user_id;
  } else if (input.user_ids !== undefined) {
    body.mode = 'multiple';
    body.user_ids = input.user_ids;
  }
  body.intent = input.intent;

  return body;
}
