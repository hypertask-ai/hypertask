import { NextResponse } from 'next/server'
import type { AgentId } from '@/lib/ids'
import { commentsCreateOperation } from '@/lib/mcp/registry/comments-create'
import { readTaskWriteBody } from '@/lib/mcp/registry/task-write-body'
import { validateTaskIdentifier } from '@/lib/mcp/tasks/resolveTask'
import { CONTENT_TYPE_ALLOWED_VALUES } from '@/lib/mcp/tasks/validators'
import type { AddCommentRequest } from './addCommentContract'
import { refuseField } from './fieldRefusal'

const acceptedFields = [...Object.keys(commentsCreateOperation.restRequest.shape), 'attachments']

export function refuseReplyTarget(body: AddCommentRequest, agentId: AgentId | null | undefined) {
  for (const field of ['reply_to_comment_id', 'reply_to_invocation_id'] as const) {
    const id = body[field]
    if (id === undefined) continue
    if (!Number.isSafeInteger(id) || id <= 0) return refuseField(false, 400, ['invalid_field', field, `${field} must be a positive integer`])
    if (!agentId) return refuseField(false, 400, ['invalid_field', field, `${field} is only supported for authenticated agent replies`])
  }
  if (body.reply_to_comment_id === undefined || body.reply_to_invocation_id === undefined) return null
  return refuseField(false, 400, ['invalid_field', 'reply_to_invocation_id', 'Provide either reply_to_comment_id or reply_to_invocation_id, not both'])
}

export function refuseCommentFields(body: AddCommentRequest, dryRun: boolean) {
  const read = readTaskWriteBody(body, acceptedFields, {})
  if (!read.ok) return NextResponse.json(read.refused, { status: 400 })
  const { task_id, ticket_number, unique_index, project_id, text, content_type, images, mentions } = body
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return refuseField(dryRun, 400, ['missing_field', 'text', 'Comment text is required'])
  }

  if (text.length > 5000) {
    return refuseField(dryRun, 400, ['invalid_field', 'text', 'Comment text must be 5000 characters or less'])
  }

  if (content_type !== undefined && content_type !== 'html' && content_type !== 'markdown') {
    return refuseField(dryRun, 400, ['invalid_field', 'content_type', 'Invalid content_type. Must be one of: html, markdown', CONTENT_TYPE_ALLOWED_VALUES])
  }

  const validation = validateTaskIdentifier({ task_id, ticket_number, unique_index, project_id })
  if (!validation.valid) {
    return refuseField(dryRun, 400, [validation.code, validation.field, validation.error])
  }

  if (ticket_number && !/^[a-zA-Z0-9_-]+$/.test(ticket_number)) {
    return refuseField(dryRun, 400, ['invalid_field', 'ticket_number', 'Invalid ticket_number format'])
  }

  if (images !== undefined) {
    if (!Array.isArray(images)) {
      return refuseField(dryRun, 400, ['invalid_field', 'images', 'images must be an array of strings'])
    }

    for (let i = 0; i < images.length; i++) {
      const imageUrl = images[i]
      if (typeof imageUrl !== 'string' || imageUrl.trim().length === 0) {
        return refuseField(dryRun, 400, ['invalid_field', `images[${i}]`, `images[${i}] must be a non-empty string URL`])
      }

      if (!imageUrl.startsWith('http://') && !imageUrl.startsWith('https://')) {
        return refuseField(dryRun, 400, ['invalid_field', `images[${i}]`, `images[${i}] must be a valid HTTP/HTTPS URL`])
      }
    }
  }

  if (mentions !== undefined && !Array.isArray(mentions)) {
    return refuseField(dryRun, 400, ['invalid_field', 'mentions', 'mentions must be an array'])
  }

  return null
}
