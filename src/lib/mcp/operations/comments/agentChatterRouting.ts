import { RefusalError } from '@/lib/api/refusal'
import type { AgentId } from '@/lib/ids'

export const COMMENT_KINDS = ['question', 'qa', 'done'] as const

export type CommentKind = (typeof COMMENT_KINDS)[number]

export const ACTIVITY_KIND = 'activity'

export const COMMENT_POST_KINDS = [...COMMENT_KINDS, ACTIVITY_KIND] as const

export type CommentPostKind = (typeof COMMENT_POST_KINDS)[number]

export function parseCommentKind(value: unknown): CommentKind | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && COMMENT_KINDS.includes(value as CommentKind)) {
    return value as CommentKind
  }
  throw new RefusalError({ status: 400, reason: 'invalid_field', field: 'kind', message: `kind must be one of: ${COMMENT_KINDS.join(', ')}` })
}

export function parseCommentPostKind(value: unknown): CommentPostKind | undefined {
  return value === ACTIVITY_KIND ? ACTIVITY_KIND : parseCommentKind(value)
}

export function canPostKind(kind: CommentPostKind | undefined, agentId: AgentId | null): boolean {
  return kind !== ACTIVITY_KIND || Boolean(agentId)
}

export function routeComment(kind?: CommentPostKind): 'comments' | 'log' {
  return kind === ACTIVITY_KIND ? 'log' : 'comments'
}
