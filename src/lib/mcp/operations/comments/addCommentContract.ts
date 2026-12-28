import type { AgentId, UserId } from '@/lib/ids'
import type { AttachmentFileInput } from '@/lib/mcp-server/validations/attachment.validation'
import type { McpAgentSummary } from '@/lib/mcp/agents'
import type { RawMentionInput } from '@/utils/controllers/comments/resolveMentionInputs'
import type { CommentKind } from './agentChatterRouting'
import type { AgentLogReceipt } from './agentLog'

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
    editedBy: { userId: UserId | number; agentId: AgentId | string | null; isAgent?: true } | null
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
  activity: AgentLogReceipt
}
