import { NextResponse } from 'next/server'
import type { z } from 'zod'

import type { AgentId } from '@/lib/ids'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { normalizeIdempotencyKey } from '@/lib/mcp/idempotency/idempotencyStore'
import { commentsCreateOperation } from '@/lib/mcp/registry/comments-create'
import { validateTaskIdentifier } from '@/lib/mcp/tasks/resolveTask'
import { CONTENT_TYPE_ALLOWED_VALUES } from '@/lib/mcp/tasks/validators'
import { COMMENT_KINDS, parseCommentKind, type CommentKind } from './agentChatterRouting'
import type { AddCommentRequest } from './types'

type AddCommentValidation =
  | { ok: false; response: NextResponse }
  | {
      ok: true
      dryRun: boolean
      kind: CommentKind | undefined
      hasImageAttachments: boolean
      clientIdempotencyKey: string | null
      idempotencyBody: Omit<AddCommentRequest, 'dry_run'>
      identifiers: z.infer<typeof commentsCreateOperation.restRequest>
    }

function refuse(body: ReturnType<typeof buildFieldError> & { valid?: false }) {
  return { ok: false as const, response: NextResponse.json(body, { status: 400 }) }
}

export async function validateAddComment({ body, agentId, headers }: {
  body: AddCommentRequest
  agentId: AgentId | string | null
  headers: Pick<Headers, 'get'>
}): Promise<AddCommentValidation> {
  if (body.inline_images !== undefined && typeof body.inline_images !== "boolean") {
    return refuse(buildFieldError("invalid_field", "inline_images", "inline_images must be a boolean"));
  }
  let hasImageAttachments = false;
  if (body.attachments !== undefined) {
    const { inlineAttachmentsSchema } = await import("@/lib/mcp-server/validations/attachment.validation");
    const attachmentInput = inlineAttachmentsSchema.safeParse(body.attachments);
    if (!attachmentInput.success) {
      return refuse(buildFieldError("invalid_field", "attachments", attachmentInput.error.issues[0]?.message ?? "Invalid attachments"));
    }
    const { isBrowserRenderableImage } = await import("@/lib/media/browserRenderableImage");
    hasImageAttachments = attachmentInput.data?.some((file) => isBrowserRenderableImage(file.content_type, file.filename)) ?? false;
  }
  const { dry_run, task_id, ticket_number, unique_index, text, content_type, project_id, images, has_attachments, mentions: mentionInputs, reply_to_comment_id, reply_to_invocation_id } = body
  if (dry_run !== undefined && typeof dry_run !== 'boolean') {
    return refuse(buildFieldError('invalid_field', 'dry_run', 'dry_run must be a boolean'))
  }
  if (has_attachments !== undefined && typeof has_attachments !== 'boolean') {
    return refuse(buildFieldError('invalid_field', 'has_attachments', 'has_attachments must be a boolean'))
  }
  const dryRun = dry_run ?? false
  let kind: CommentKind | undefined
  try {
    kind = parseCommentKind(body.kind)
  } catch (error) {
    return refuse(buildFieldError('invalid_field', 'kind', error instanceof Error ? error.message : 'Invalid kind', COMMENT_KINDS))
  }
  const { dry_run: _dryRun, ...idempotencyBody } = body

  if (
    reply_to_comment_id !== undefined &&
    (!Number.isSafeInteger(reply_to_comment_id) || reply_to_comment_id <= 0)
  ) {
    return refuse(buildFieldError(
      'invalid_field',
      'reply_to_comment_id',
      'reply_to_comment_id must be a positive integer'
    ))
  }
  if (reply_to_comment_id !== undefined && !agentId) {
    return refuse(buildFieldError(
      'invalid_field',
      'reply_to_comment_id',
      'reply_to_comment_id is only supported for authenticated agent replies'
    ))
  }

  if (
    reply_to_invocation_id !== undefined &&
    (!Number.isSafeInteger(reply_to_invocation_id) || reply_to_invocation_id <= 0)
  ) {
    return refuse(buildFieldError(
      'invalid_field',
      'reply_to_invocation_id',
      'reply_to_invocation_id must be a positive integer'
    ))
  }
  if (reply_to_invocation_id !== undefined && !agentId) {
    return refuse(buildFieldError(
      'invalid_field',
      'reply_to_invocation_id',
      'reply_to_invocation_id is only supported for authenticated agent replies'
    ))
  }
  if (
    reply_to_invocation_id !== undefined &&
    reply_to_comment_id !== undefined
  ) {
    return refuse(buildFieldError(
      'invalid_field',
      'reply_to_invocation_id',
      'Provide either reply_to_comment_id or reply_to_invocation_id, not both'
    ))
  }

  let clientIdempotencyKey: string | null
  try {
    clientIdempotencyKey = normalizeIdempotencyKey(
      headers.get('Idempotency-Key')
    )
  } catch (error) {
    return refuse({
      ...buildFieldError(
        'invalid_field',
        'Idempotency-Key',
        error instanceof Error ? error.message : 'Invalid Idempotency-Key header'
      ),
      ...(dryRun && { valid: false as const })
    })
  }

  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return refuse({
      ...buildFieldError('missing_field', 'text', 'Comment text is required'),
      ...(dryRun && { valid: false as const })
    })
  }

  if (text.length > 5000) {
    return refuse({
      ...buildFieldError(
        'invalid_field',
        'text',
        'Comment text must be 5000 characters or less'
      ),
      ...(dryRun && { valid: false as const })
    })
  }

  if (content_type !== undefined && content_type !== 'html' && content_type !== 'markdown') {
    return refuse({
      ...buildFieldError(
        'invalid_field',
        'content_type',
        'Invalid content_type. Must be one of: html, markdown',
        CONTENT_TYPE_ALLOWED_VALUES
      ),
      ...(dryRun && { valid: false as const })
    })
  }

  const validation = validateTaskIdentifier({ task_id, ticket_number, unique_index, project_id })
  if (!validation.valid) {
    return refuse({
      ...buildFieldError(validation.code, validation.field, validation.error),
      ...(dryRun && { valid: false as const })
    })
  }

  if (ticket_number && !/^[a-zA-Z0-9_-]+$/.test(ticket_number)) {
    return refuse({
      ...buildFieldError(
        'invalid_field',
        'ticket_number',
        'Invalid ticket_number format'
      ),
      ...(dryRun && { valid: false as const })
    })
  }

  if (images !== undefined) {
    if (!Array.isArray(images)) {
      return refuse({
        ...buildFieldError(
          'invalid_field',
          'images',
          'images must be an array of strings'
        ),
        ...(dryRun && { valid: false as const })
      })
    }

    for (let i = 0; i < images.length; i++) {
      const imageUrl = images[i]
      if (typeof imageUrl !== 'string' || imageUrl.trim().length === 0) {
        return refuse({
          ...buildFieldError(
            'invalid_field',
            `images[${i}]`,
            `images[${i}] must be a non-empty string URL`
          ),
          ...(dryRun && { valid: false as const })
        })
      }

      if (!imageUrl.startsWith('http://') && !imageUrl.startsWith('https://')) {
        return refuse({
          ...buildFieldError(
            'invalid_field',
            `images[${i}]`,
            `images[${i}] must be a valid HTTP/HTTPS URL`
          ),
          ...(dryRun && { valid: false as const })
        })
      }
    }
  }

  if (mentionInputs !== undefined && !Array.isArray(mentionInputs)) {
    return refuse({
      ...buildFieldError('invalid_field', 'mentions', 'mentions must be an array'),
      ...(dryRun && { valid: false as const })
    })
  }

  const parsed = commentsCreateOperation.restRequest.safeParse(body)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    return refuse({ ...buildFieldError('invalid_field', String(issue.path[0] ?? 'body'), issue.message), ...(dryRun && { valid: false as const }) })
  }

  return {
    ok: true,
    dryRun,
    kind,
    hasImageAttachments,
    clientIdempotencyKey,
    idempotencyBody,
    identifiers: parsed.data,
  }
}
