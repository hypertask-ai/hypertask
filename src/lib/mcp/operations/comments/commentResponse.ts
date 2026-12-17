import type { Prisma } from '@prisma/client'
import type { McpAgentSummary } from '@/lib/mcp/agents'
import type { McpCommentReaction } from '@/lib/mcp/comments/reactionResponse'
import type { getMcpSkillContext } from '@/lib/mcp/skills/context'
import type { TaskAgentLogEntry } from '@/lib/agentRuns/taskAgentLog'
import type { AttachmentFileInput } from '@/lib/mcp-server/validations/attachment.validation'
import type { RawMentionInput } from '@/utils/controllers/comments/resolveMentionInputs'
import type { CommentKind } from './agentChatterRouting'
import type { AgentLogPrincipal } from './agentLog'

export interface CommentItem {
  id: number
  text: string
  commentText: string
  createdAt: string
  editedAt: string | null
  editedBy: { userId: number; agentId: string | null; isAgent?: true } | null
  type?: 'comment' | 'activity'
  kind: string | null
  activity?: Prisma.JsonValue | null
  creatorId?: number
  creator?: {
    id: number
    email: string
    displayName?: string
  }
  agent?: McpAgentSummary
  agent_display_name?: string
  attachments?: Array<{
    id: number
    fileName: string
    fileType: string
    fileSize: number | string
    fileSource: string
  }>
  reactions?: McpCommentReaction[]
}

export interface ListCommentsResponse {
  skill_context: Awaited<ReturnType<typeof getMcpSkillContext>>
  success: boolean
  comments: CommentItem[]
  total: number
  limit: number
  offset: number
  nextCursor?: string | null
  agent_activity?: TaskAgentLogEntry[]
}

export interface McpMentionInput {
  user_id?: number
  agent_id?: string
  display_name: string
}

export interface AddCommentRequest {
  dry_run?: boolean
  kind?: CommentKind
  task_id?: number
  ticket_number?: string
  unique_index?: number
  text: string
  attachments?: AttachmentFileInput[]
  inline_images?: boolean
  content_type?: 'html' | 'markdown'
  project_id?: number
  images?: string[]
  has_attachments?: boolean
  mentions?: RawMentionInput[]
  reply_to_comment_id?: number
  reply_to_invocation_id?: number
}

export type AddCommentResponse = {
  success: boolean
  routedTo: 'comments'
  visibleToPeople: true
  url: string
  idempotent_replayed?: true
  agent?: McpAgentSummary
  comment: {
    kind: string | null
    id: number
    text: string
    createdAt: string
    editedAt: string | null
    editedBy: { userId: number; agentId: string | null; isAgent?: true } | null
    creatorId?: number
    agent?: McpAgentSummary
    agent_display_name?: string
    attachments?: Array<{
      id: number
      fileName: string
      fileType: string
      fileSize: string
      fileSource?: string
    }>
  }
} | {
  success: boolean
  routedTo: 'log'
  visibleToPeople: false
  notice: string
  url: string
  idempotent_replayed?: true
  activity: {
    id: string
    runId: string
    type: string
    text: string
    createdAt: string
  }
}

export type AgentLogEntry = { principal: AgentLogPrincipal; text: string }

export const COMMENT_LIST_FIELDS = [
  'id',
  'text',
  'commentText',
  'createdAt',
  'editedAt',
  'editedBy',
  'kind',
  'creatorId',
  'creator',
  'agent',
  'agent_display_name',
  'attachments',
  'reactions',
] as const

export const COMMENT_LIST_ACTIVITY_FIELDS = ['type', 'activity'] as const
