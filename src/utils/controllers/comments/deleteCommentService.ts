import type { Prisma } from '@prisma/client'
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types'
import type { AgentId, UserId } from '@/lib/ids'
import { RefusalError } from '@/lib/api/refusalError'
import { REFUSAL_REASON } from '@/lib/api/refusalReason'
import { HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG, isFeatureEnabled } from '@/lib/flags'
import { canDeleteComment } from '@/lib/htc/isCommentCreatedByUser'
import { projectContentAccessWhere } from '@/utils/controllers/projects/getAllIncludes'
import prisma from '@/lib/prisma'
import { deleteCommentInTurbopuffer } from '@/utils/controllers/turbopuffer/turbopufferHelper'

export interface DeleteCommentParams {
  commentId: number
  actor: {
    userId: UserId | number
    agentId?: AgentId | string | null
    teamScope?: AgentTokenTeamScope | null
  }
}

const commentNotFound = () =>
  new RefusalError({ status: 404, reason: REFUSAL_REASON.notFound, message: 'Comment not found' })

const deletionForbidden = (message: string) =>
  new RefusalError({ status: 403, reason: REFUSAL_REASON.forbidden, message })

function isPullRequestUnlinkActivity(activity: unknown): boolean {
  if (!activity || typeof activity !== 'object' || Array.isArray(activity)) return false
  if ((activity as { type?: unknown }).type !== 'TaskPullRequest') return false
  const data = (activity as { data?: unknown }).data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  return (data as { action?: unknown }).action === 'unlinked'
}

async function removeComment(db: Prisma.TransactionClient, { commentId, actor }: DeleteCommentParams, mayDelete: typeof canDeleteComment) {
  const comment = await db.comment.findUnique({
    where: { id: commentId },
    select: { id: true, taskId: true, creatorId: true, activity: true }
  })

  if (!comment) {
    throw commentNotFound()
  }

  if (actor.teamScope != null) {
    await db.$queryRaw`SELECT id FROM "Task" WHERE id = ${comment.taskId} FOR UPDATE`
    if (!await db.comment.findFirst({
      where: { id: commentId, task: { project: projectContentAccessWhere(actor.userId, actor.agentId, actor.teamScope) } }, select: { id: true },
    })) throw commentNotFound()
  }

  if (!mayDelete(comment, actor.userId as UserId)) throw deletionForbidden('You can only delete your own comments')

  if (isPullRequestUnlinkActivity(comment.activity)) {
    throw deletionForbidden('Comment cannot be deleted')
  }

  await db.notification.updateMany({
    where: { commentId },
    data: { status: 'Deleted' }
  })

  await db.attachment.deleteMany({
    where: { commentId }
  })

  const deleteResult = await db.comment.deleteMany({
    where: {
      id: commentId
    }
  })

  if (deleteResult.count === 0) {
    throw commentNotFound()
  }

  if (comment.taskId !== null && comment.creatorId !== null) {
    await db.task.update({
      where: { id: comment.taskId },
      data: { totalComments: { decrement: 1 } },
    })
  }
}

export async function deleteCommentService(params: DeleteCommentParams) {
  const remove = (mayDelete: typeof canDeleteComment) => prisma.$transaction((tx) => removeComment(tx, params, mayDelete))
  const enforceOwnership = await isFeatureEnabled(HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG, params.actor.userId)
  await (enforceOwnership ? remove(canDeleteComment) : remove(() => true))

  await deleteCommentInTurbopuffer(params.commentId)

  return { deleted: true }
}
