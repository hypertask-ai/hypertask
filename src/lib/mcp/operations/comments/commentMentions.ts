import { NextResponse } from 'next/server'

import type { ProjectId, UserId } from '@/lib/ids'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { validateProjectMemberIds } from '@/lib/mcp/tasks/services'
import type { RawMentionInput } from '@/utils/controllers/comments/resolveMentionInputs'
import type { McpMentionInput } from './types'

export async function refuseNonMembers({ field, memberIds, projectId, dryRun }: {
  field: 'mentions' | 'text'
  memberIds: number[]
  projectId: ProjectId | number
  dryRun: boolean
}): Promise<NextResponse | null> {
  const memberCheck = await validateProjectMemberIds(projectId, memberIds)

  if (memberCheck.error) {
    return NextResponse.json(
      {
        ...buildFieldError(
          memberCheck.error.status === 404 ? 'not_found' : 'invalid_field',
          field,
          memberCheck.error.message
        ),
        ...(dryRun && { valid: false })
      },
      { status: memberCheck.error.status }
    )
  }

  if (memberCheck.invalidIds.length > 0) {
    return NextResponse.json(
      {
        ...buildFieldError(
          'invalid_field',
          field,
          `User(s) ${memberCheck.invalidIds.join(', ')} are not members of this project and cannot be mentioned.`
        ),
        details: { field, code: 'not_project_member', invalidIds: memberCheck.invalidIds },
        ...(dryRun && { valid: false })
      },
      { status: 400 }
    )
  }

  return null
}

export async function resolveCommentMentions({ mentionInputs, projectId, userId, dryRun }: {
  mentionInputs: RawMentionInput[] | undefined
  projectId: ProjectId | number
  userId: UserId | number
  dryRun: boolean
}): Promise<{ ok: true; mentions: McpMentionInput[] | undefined } | { ok: false; response: NextResponse }> {
  let mentions: McpMentionInput[] | undefined

  if (mentionInputs && mentionInputs.length > 0) {
    const { mentionProblemMessage, resolveMentionInputs } = await import('@/utils/controllers/comments/resolveMentionInputs')
    const resolution = await resolveMentionInputs({
      inputs: mentionInputs,
      projectId,
      requestingUserId: userId,
      allowAgents: true,
    })
    if (resolution.error) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            ...buildFieldError(
              resolution.error.status === 404 ? 'not_found' : 'invalid_field',
              'mentions',
              resolution.error.message
            ),
            ...(dryRun && { valid: false })
          },
          { status: resolution.error.status }
        ),
      }
    }
    if (resolution.invalid) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            ...buildFieldError(
              'invalid_field',
              'mentions',
              'each mention must be a board member name or id, or { user_id, display_name }'
            ),
            ...(dryRun && { valid: false })
          },
          { status: 400 }
        ),
      }
    }
    if (resolution.problems.length > 0) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            ...buildFieldError('invalid_field', 'mentions', mentionProblemMessage(resolution.problems[0])),
            details: {
              field: 'mentions',
              code: resolution.problems[0].reason === 'ambiguous' ? 'ambiguous_mention' : 'unknown_mention',
              problems: resolution.problems,
            },
            ...(dryRun && { valid: false })
          },
          { status: 400 }
        ),
      }
    }
    mentions = resolution.mentions
  }

  if (mentions && mentions.length > 0) {
    const refusal = await refuseNonMembers({
      field: 'mentions',
      memberIds: mentions
        .map((mention) => mention.user_id)
        .filter((id): id is number => typeof id === 'number'),
      projectId,
      dryRun,
    })
    if (refusal) return { ok: false, response: refusal }
  }

  return { ok: true, mentions }
}
