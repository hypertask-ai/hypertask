import { RefusalError } from '@/lib/api/refusal'
import type { AgentId } from '@/lib/ids'

export const COMMENT_KINDS = ['question', 'qa', 'done'] as const

export type CommentKind = (typeof COMMENT_KINDS)[number]

export function parseCommentKind(value: unknown): CommentKind | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && COMMENT_KINDS.includes(value as CommentKind)) {
    return value as CommentKind
  }
  throw new RefusalError({ status: 400, reason: 'invalid_field', field: 'kind', message: `kind must be one of: ${COMMENT_KINDS.join(', ')}` })
}

export function routeComment({ agentId, kind, legacy }: {
  agentId?: AgentId | string | null
  kind?: CommentKind
  legacy?: { flagEnabled: boolean; replyToCommentId?: number; replyToInvocationId?: number; mentionsPerson: boolean; hasImages: boolean }
}): 'comments' | 'log' {
  if (legacy) {
    return legacy.flagEnabled && agentId && kind === undefined && legacy.replyToCommentId === undefined &&
      legacy.replyToInvocationId === undefined && !legacy.mentionsPerson && !legacy.hasImages
      ? 'log'
      : 'comments'
  }
  return agentId && kind === undefined ? 'log' : 'comments'
}
