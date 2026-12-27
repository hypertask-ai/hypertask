import { z } from 'zod'
import { TOOL_METADATA } from './config/tool-metadata'
import { ListQueryParseError, assertKnownProjectionFields, parseFields, readProjectionField } from '@/lib/mcp/listQuery'

const SHARED_TASK_FIELDS = [
  'id', 'ticketNumber', 'previousTicketNumbers', 'uniqueIndex', 'title', 'description', 'section',
  'boardId', 'boardTitle', 'projectId', 'dueDate', 'createdAt', 'agent', 'url',
]

const TASK_READ_FIELDS = [
  ...SHARED_TASK_FIELDS, 'sectionId', 'status', 'priority', 'assignees', 'assigneeCount', 'labels',
  'updatedAt', 'permanentlyDeleteAt', 'parent_id', 'parent_task', 'sub_tasks', 'blockerCommentId',
  'waitingOnUserId', 'savedContent',
]

type Projection = { rows: string; known?: readonly string[] }

const PROJECTIONS: Record<string, Projection> = {
  [TOOL_METADATA.LIST_TASKS.name]: {
    rows: 'tasks',
    known: [...TASK_READ_FIELDS, 'link', 'sectionIsDone', 'blockingTasks', 'labelCount', 'commentCount'],
  },
  [TOOL_METADATA.GET_TASKS.name]: {
    rows: 'tasks',
    known: [
      ...TASK_READ_FIELDS, 'waitingOnSetAt', 'waitingOnAgentId', 'waitingOnAgent', 'estimate', 'riskLevel',
      'acceptanceCriteria', 'verifyCommand', 'followers', 'attachments', 'customFieldValues', 'pullRequests',
      'totalComments', 'staleness', 'createdBy', 'skill_context', 'ai_summary',
    ],
  },
  [TOOL_METADATA.SEARCH_TASKS.name]: {
    rows: 'tasks',
    known: [...SHARED_TASK_FIELDS, 'link', 'commentId', 'commentText', 'commentCreatedAt'],
  },
  [TOOL_METADATA.LIST_PROJECTS.name]: {
    rows: 'projects',
    known: [
      'id', 'title', 'description', 'name', 'uniqueIdentifier', 'ownerId', 'owner', 'memberCount', 'taskCount',
      'defaultSections', 'sections', 'labels', 'status', 'createdAt', 'teamId',
    ],
  },
  [TOOL_METADATA.SECTION_CRUD.name]: {
    rows: 'sections',
    known: ['id', 'section_title', 'name', 'projectId', 'visibility', 'deleted', 'ranking', 'isDone', 'autoAssign', 'taskCount', 'role'],
  },
  [TOOL_METADATA.LIST_LABELS.name]: { rows: 'labels', known: ['id', 'name'] },
  [TOOL_METADATA.LIST_AGENTS.name]: {
    rows: 'agents',
    known: ['id', 'display_name', 'revoked', 'created_at', 'visibility', 'boards', 'team_bound'],
  },
  [TOOL_METADATA.GET_COMMENTS.name]: { rows: 'comments' },
}

function requestedFields(input: unknown): string[] {
  const fields = (input as { fields?: unknown } | null | undefined)?.fields
  return typeof fields === 'string' || Array.isArray(fields) ? parseFields(fields as string | string[]) : []
}

function sourceField(toolName: string, field: string): string {
  return field === 'ticket' && PROJECTIONS[toolName]?.known?.includes('ticketNumber') ? 'ticketNumber' : field
}

export function withSourceFields(toolName: string, input: unknown): unknown {
  if (!input || typeof input !== 'object' || !('fields' in input)) return input
  const fields = requestedFields(input)
  const sources = fields.map((field) => sourceField(toolName, field))
  if (sources.every((field, index) => field === fields[index])) return input
  const unique = [...new Set(sources)]
  return { ...input, fields: Array.isArray(input.fields) ? unique : unique.join(',') }
}

export function assertToolProjection(toolName: string, input: unknown): void {
  const known = PROJECTIONS[toolName]?.known
  if (!known) return
  try {
    assertKnownProjectionFields(requestedFields(input).map((field) => sourceField(toolName, field)), known)
  } catch (error) {
    if (!(error instanceof ListQueryParseError)) throw error
    throw new z.ZodError([{ code: 'custom', path: ['fields'], message: error.message }])
  }
}

export function projectToolRows(
  toolName: string,
  input: unknown,
  data: unknown,
): { rows: Record<string, unknown>; envelope: Record<string, unknown> } | null {
  const fields = requestedFields(input)
  const key = PROJECTIONS[toolName]?.rows
  if (!key || fields.length === 0 || !data || typeof data !== 'object') return null
  const { [key]: rows, ...envelope } = data as Record<string, unknown>
  if (!Array.isArray(rows)) return null
  return {
    envelope,
    rows: {
      [key]: rows.map((row) => Object.fromEntries(
        fields.map((field) => {
          const source = sourceField(toolName, field)
          return [field, row?.[source] ?? readProjectionField(row ?? {}, source) ?? null]
        }),
      )),
    },
  }
}
