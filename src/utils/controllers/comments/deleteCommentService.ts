import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types'
import type { AgentId, UserId } from '@/lib/ids'
import { RefusalError } from '@/lib/api/refusalError'
import { REFUSAL_REASON } from '@/lib/api/refusalReason'
import { HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG, isFeatureEnabled } from '@/lib/flags'
import { canDeleteComment } from '@/lib/htc/isCommentCreatedByUser'
import { projectContentAccessWhere } from '@/utils/controllers/projects/getAllIncludes'
import prisma from '@/lib/prisma'
import { deleteCommentInTurbopuffer } from '@/utils/controllers/turbopuffer/turbopufferHelper'

export interface DeleteCommentActor {
  userId: UserId | number
  agentId?: AgentId | string | null
  teamScope?: AgentTokenTeamScope | null
}

export interface DeleteCommentParams {
  commentId: number
  actor: DeleteCommentActor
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

async function removeComment({ commentId, actor }: DeleteCommentParams, mayDelete: typeof canDeleteComment) {
  await prisma.$transaction(async (tx) => {
    const comment = await tx.comment.findUnique({
      where: { id: commentId },
      select: { id: true, taskId: true, creatorId: true, activity: true },
    })
    if (!comment) throw commentNotFound()

    if (actor.teamScope != null) {
      await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${comment.taskId} FOR UPDATE`
      const accessible = await tx.comment.findFirst({
        where: {
          id: comment.id,
          task: { project: projectContentAccessWhere(actor.userId, actor.agentId, actor.teamScope) },
        },
        select: { id: true },
      })
      if (!accessible) throw commentNotFound()
    }

    if (!mayDelete(comment, actor.userId)) {
      throw deletionForbidden('You can only delete your own comments')
    }
    if (isPullRequestUnlinkActivity(comment.activity)) {
      throw deletionForbidden('Comment cannot be deleted')
    }

    await tx.notification.updateMany({
      where: { commentId: comment.id },
      data: { status: 'Deleted' },
    })
    await tx.attachment.deleteMany({ where: { commentId: comment.id } })
    const deleted = await tx.comment.deleteMany({ where: { id: comment.id } })
    if (deleted.count === 0) throw commentNotFound()

    if (comment.creatorId !== null) {
      await tx.task.update({
        where: { id: comment.taskId },
        data: { totalComments: { decrement: 1 } },
      })
    }
  })

  await deleteCommentInTurbopuffer(commentId)

  return { deleted: true }
}

export async function deleteCommentService(params: DeleteCommentParams) {
  if (await isFeatureEnabled(HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG, params.actor.userId)) return removeComment(params, canDeleteComment)
  return removeComment(params, () => true)
}
