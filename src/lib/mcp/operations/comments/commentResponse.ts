import { overlayDurableAgentDisplayName } from '@/lib/agents/publicAgent'
import type { ProjectId, UserId } from '@/lib/ids'
import { mapVisibleMcpAgent, mcpVisibleAgentSelect } from '@/lib/mcp/agents'
import { withActivityMetadata } from '@/lib/mcp/comments/activityMetadata'
import {
  commentReactionInclude,
  mapMcpCommentReaction,
  type VisibleReactionAgents,
} from '@/lib/mcp/comments/reactionResponse'
import type { CommentItem } from './types'

export const commentInclude = (userId: UserId | number, projectId: ProjectId | number) => ({
  creator: {
    select: {
      id: true,
      email: true,
      displayName: true
    }
  },
  agent: {
    select: mcpVisibleAgentSelect(userId, projectId),
  },
  attachments: {
    select: {
      id: true,
      fileName: true,
      fileType: true,
      fileSize: true,
      fileSource: true
    }
  },
  reactions: commentReactionInclude
})

export function mapCommentToResponse(
  comment: any,
  userId: UserId | number,
  projectId: ProjectId | number,
  includeActivity = false,
  reactionAgents: VisibleReactionAgents = new Map()
): CommentItem {
  const agent = mapVisibleMcpAgent(comment.agent, userId, projectId)
  const agentVisible = !comment.agent ? !comment.agentDisplayName : Boolean(agent)
  const agentDisplayName = agentVisible
    ? comment.agentDisplayName
    : 'Private agent'
  const mappedComment: CommentItem = {
    id: comment.id,
    text: comment.text,
    commentText: comment.commentText || comment.text,
    createdAt: comment.createdAt.toISOString(),
    editedAt: comment.editedAt?.toISOString() ?? null,
    kind: comment.kind ?? null,
    editedBy: comment.editedByUserId != null
      ? {
          userId: comment.editedByUserId,
          agentId: comment.editedByAgentId && reactionAgents.has(comment.editedByAgentId) ? comment.editedByAgentId : null,
          ...(comment.editedByAgentId ? { isAgent: true as const } : {})
        }
      : null,
    creatorId: comment.creatorId || undefined,
    creator: comment.creator ? {
      id: comment.creator.id,
      email: comment.creator.email,
      displayName: comment.creator.displayName || undefined
    } : undefined,
    ...(agent ? { agent } : {}),
    ...(agentDisplayName
      ? { agent_display_name: agentDisplayName }
      : {}),
    attachments: comment.attachments.map((a: any) => ({
      id: a.id,
      fileName: a.fileName || '',
      fileType: a.fileType,
      fileSize: a.fileSize ? (typeof a.fileSize === 'string' ? parseInt(a.fileSize) || 0 : a.fileSize) : 0,
      fileSource: a.fileSource || ''
    })),
    reactions: comment.reactions.map((reaction: Parameters<typeof mapMcpCommentReaction>[0]) =>
      mapMcpCommentReaction(reaction, reactionAgents)
    )
  }

  if (!includeActivity) return mappedComment

  return withActivityMetadata(mappedComment, comment.activity)
}

export function applyDurableCommentAttribution<T extends object>(
  mapped: T,
  comment: any,
  userId: UserId | number,
  projectId: ProjectId | number
): T {
  return overlayDurableAgentDisplayName(mapped, {
    hasAgentRow: Boolean(comment.agent),
    visibleAgent: mapVisibleMcpAgent(comment.agent, userId, projectId),
    storedDisplayName: comment.agentDisplayName,
  })
}
