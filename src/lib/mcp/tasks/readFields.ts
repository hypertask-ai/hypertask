const SHARED_TASK_FIELDS = [
  'id', 'ticketNumber', 'previousTicketNumbers', 'uniqueIndex', 'title', 'description', 'section',
  'boardId', 'boardTitle', 'projectId', 'dueDate', 'createdAt', 'agent', 'url',
]

const TASK_READ_FIELDS = [
  ...SHARED_TASK_FIELDS, 'sectionId', 'status', 'priority', 'assignees', 'assigneeCount', 'labels',
  'updatedAt', 'permanentlyDeleteAt', 'parent_id', 'parent_task', 'sub_tasks', 'blockerCommentId',
  'waitingOnUserId', 'savedContent',
]

export const TASK_LIST_FIELDS: readonly string[] = [
  ...TASK_READ_FIELDS, 'link', 'sectionIsDone', 'blockingTasks', 'labelCount', 'commentCount',
]

export const TASK_DETAIL_FIELDS: readonly string[] = [
  ...TASK_READ_FIELDS, 'waitingOnSetAt', 'waitingOnAgentId', 'waitingOnAgent', 'estimate', 'riskLevel',
  'acceptanceCriteria', 'verifyCommand', 'followers', 'attachments', 'customFieldValues', 'pullRequests',
  'totalComments', 'staleness', 'createdBy', 'skill_context', 'ai_summary',
]

export const TASK_SEARCH_FIELDS: readonly string[] = [
  ...SHARED_TASK_FIELDS, 'link', 'commentId', 'commentText', 'commentCreatedAt',
]
